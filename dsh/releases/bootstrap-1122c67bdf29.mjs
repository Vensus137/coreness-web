/**
 * The Coreness bootstrap: a standalone Node ESM loader that reads the static channel manifest, checks
 * the access token against the release, downloads and decrypts the installer and runs it. It imports
 * only Node builtins, keeps its own copy of the release format (key derivation, key id, AAD, CRN1
 * AES-256-GCM decrypt), prints ASCII messages and never prints the token or manifest contents. The
 * token comes from `--key`, else `CORENESS_INSTALL_KEY`, else a prompt in the same terminal after the
 * channel manifest is loaded; the installer receives it through `CORENESS_INSTALL_KEY` in the child
 * environment, never in argv. It writes no state, update record or pending command; the plaintext
 * installer is written atomically beside the saved copy and a failed download, decrypt or verify
 * leaves the previously saved installer untouched.
 *
 *   node bootstrap.mjs [--key <token>] --base <url> --channel <stable|preview> [--data <dir>]
 *                      [--node <path>] [--installer <path>] [--] [installer options...]
 *
 * Options after the recognized ones are passed to the installer. The bootstrap always passes --base,
 * --channel, --node and --data to the installer before them, plus the token in CORENESS_INSTALL_KEY,
 * and exits with the installer's exit code. Usage errors exit 2.
 */
import { createDecipheriv, createHash } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'

const DEFAULT_BASE = 'https://coreness.ru/dsh/releases'
const CHANNELS = Object.freeze(['stable', 'preview'])
const MANIFEST_TIMEOUT_MS = 30_000
const INSTALLER_TIMEOUT_MS = 60_000
const RETRY_DELAY_MS = 1_000
const MANIFEST_MAX_BYTES = 2 * 1024 * 1024
const INSTALLER_MAX_BYTES = 8 * 1024 * 1024
const RELEASE_MAGIC = 'CRN1'
const RELEASE_NONCE_BYTES = 12
const RELEASE_TAG_BYTES = 16
const RELEASE_OVERHEAD_BYTES = 4 + RELEASE_NONCE_BYTES + RELEASE_TAG_BYTES
const RELEASE_KEY_CONTEXT = 'coreness-release-v1'

const USAGE = `Coreness bootstrap - load the current release from the static update files and run the installer

  node bootstrap.mjs [--key <token>] --base <url> --channel <stable|preview> [--data <dir>]
                     [--node <path>] [--installer <path>] [--] [installer options...]

  --key <token>          access token; optional, for tests and automation; without it the token comes
                         from CORENESS_INSTALL_KEY and then a prompt in this terminal
  --base <url>           delivery base URL (default: https://coreness.ru/dsh/releases)
  --channel <stable|preview>  release channel; required
  --data <dir>           data root (default: CORENESS_DATA, then %LOCALAPPDATA%\\Coreness)
  --node <path>          Node executable passed to the installer (default: this Node)
  --installer <path>     where the decrypted installer is saved (default: <data>\\installer.mjs)
  --                     end of bootstrap options; everything after it goes to the installer
  --help                 this text

  The bootstrap reads the channel manifest first, resolves the access token from --key, else
  CORENESS_INSTALL_KEY, else a prompt in this terminal, and checks its key id against the release
  before downloading anything. It then downloads the encrypted installer, verifies its size and
  SHA-256, saves it atomically and runs it with the token in CORENESS_INSTALL_KEY, never in argv. A
  wrong token prints an access-token message and exits 1 without touching the installer, the state or
  the profile. Options after the recognized ones are passed to the installer after --base, --channel,
  --node and --data. Usage errors exit 2; the installer's exit code is passed through.`

class UsageError extends Error {}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function isChannel(value) {
  return value === 'stable' || value === 'preview'
}

function isSemver(value) {
  return /^\d+\.\d+\.\d+$/u.test(String(value))
}

function isValidKey(value) {
  return typeof value === 'string' && value.length > 0 && /^[\x21-\x7e]+$/u.test(value)
}

function isSafeReleasePath(value) {
  if (typeof value !== 'string' || value === '') return false
  if (!/^[A-Za-z0-9._/-]+$/u.test(value)) return false
  if (value.startsWith('/') || value.includes('\\') || value.includes('?') || value.includes('#')) return false
  if (/^[A-Za-z]:/u.test(value)) return false
  const segments = value.split('/')
  return !segments.some((segment) => segment === '' || segment === '.' || segment === '..')
}

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

/* The release format is duplicated here on purpose: the bootstrap is published alone and imports
   nothing from the repository. The publish helper and the installer carry the same derivation,
   key id, AAD and container, and the smoke proves the three agree. */
function deriveReleaseKey(key) {
  return createHash('sha256').update(Buffer.from(`${RELEASE_KEY_CONTEXT}\0${key}`, 'utf8')).digest()
}

function releaseKeyId(key) {
  return deriveReleaseKey(key).toString('hex').slice(0, 12)
}

function decryptReleaseFile({ key, kind, version, ciphertext }) {
  if (kind !== 'archive' && kind !== 'installer') throw new Error('unknown release file kind')
  const bytes = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext)
  if (bytes.length < RELEASE_OVERHEAD_BYTES) throw new Error('the release file is shorter than the container minimum')
  if (!bytes.subarray(0, 4).equals(Buffer.from(RELEASE_MAGIC, 'ascii'))) throw new Error('the release file has no CRN1 magic')
  const material = deriveReleaseKey(key)
  const keyId = material.toString('hex').slice(0, 12)
  const nonce = bytes.subarray(4, 4 + RELEASE_NONCE_BYTES)
  const tag = bytes.subarray(bytes.length - RELEASE_TAG_BYTES)
  const body = bytes.subarray(4 + RELEASE_NONCE_BYTES, bytes.length - RELEASE_TAG_BYTES)
  const aad = Buffer.from(`${RELEASE_KEY_CONTEXT}\0${kind}\0${version}\0${keyId}`, 'utf8')
  const decipher = createDecipheriv('aes-256-gcm', material, nonce, { authTagLength: RELEASE_TAG_BYTES })
  decipher.setAAD(aad)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

/* ---------------------------------------------------------------------------------------------------- */
/* Manifest and file validation                                                                         */
/* ---------------------------------------------------------------------------------------------------- */

function isIsoUtc(value) {
  if (typeof value !== 'string') return false
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value)) return false
  return Number.isFinite(Date.parse(value))
}

function releaseFileProblems(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (!isSafeReleasePath(value.path)) return false
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(value.sha256)) return false
  if (!Number.isInteger(value.size) || value.size <= 0) return false
  return true
}

/** Whether a parsed channel manifest has the exact shape this bootstrap understands. */
function validManifest(manifest, channel) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return false
  if (manifest.schema !== 1) return false
  if (manifest.channel !== channel) return false
  if (!hasOwn(manifest, 'release')) return false
  if (manifest.release === null) return true
  const record = manifest.release
  if (record === null || typeof record !== 'object' || Array.isArray(record)) return false
  if (record.schema !== 1) return false
  if (!isSemver(record.version)) return false
  if (!isIsoUtc(record.releasedAt)) return false
  if (typeof record.keyId !== 'string' || !/^[0-9a-f]{12}$/u.test(record.keyId)) return false
  if (typeof record.notes !== 'string') return false
  return releaseFileProblems(record.archive) && releaseFileProblems(record.installer)
}

/* ---------------------------------------------------------------------------------------------------- */
/* HTTP helpers                                                                                         */
/* ---------------------------------------------------------------------------------------------------- */

async function discard(response) {
  try {
    await response.body?.cancel()
  } catch {
    /* the refused or unneeded answer body is not read */
  }
}

/** Reads a response body up to `maxBytes`; a larger body is refused and cancelled. */
async function readLimited(response, maxBytes) {
  if (response.body === null) return { ok: true, bytes: Buffer.alloc(0) }
  const chunks = []
  let total = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      total += chunk.length
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          /* the over-limit stream is abandoned */
        }
        return { ok: false, tooLarge: true }
      }
      chunks.push(chunk)
    }
  } catch (error) {
    return { ok: false, error }
  }
  return { ok: true, bytes: Buffer.concat(chunks) }
}

function normalizeBase(value) {
  if (!isValidKey(value)) throw new UsageError('--base needs an http(s) URL')
  const base = value.trim().replace(/\/+$/u, '')
  if (!/^https?:\/\/[^\s]+$/iu.test(base)) throw new UsageError('--base needs an http(s) URL')
  return base
}

/**
 * Reads the channel manifest: one retry after one second on a network error, timeout or 5xx. Returns
 * `{ kind: 'ok', release }` or a failure kind; no manifest content is ever returned in a message. The
 * manifest is read before the access token is asked for or checked.
 */
async function readManifest({ base, channel }) {
  let lastFailure = 'the update files could not be reached'
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let response
    try {
      response = await fetch(`${base}/channels/${channel}.json?t=${Date.now()}`, {
        method: 'GET',
        headers: { 'cache-control': 'no-store' },
        signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
      })
    } catch {
      lastFailure = 'the update files could not be reached'
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      break
    }
    if (response.status === 404) {
      await discard(response)
      return { kind: 'no-release' }
    }
    if (response.status >= 500 && response.status <= 599) {
      await discard(response)
      lastFailure = 'the update files could not be reached'
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      break
    }
    if (response.status !== 200) {
      await discard(response)
      return { kind: 'unreachable', detail: `the channel manifest answered HTTP ${response.status}` }
    }
    const read = await readLimited(response, MANIFEST_MAX_BYTES)
    if (!read.ok && read.tooLarge === true) return { kind: 'manifest' }
    if (!read.ok) {
      lastFailure = 'the update files could not be reached'
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      break
    }
    let manifest
    try {
      manifest = JSON.parse(read.bytes.toString('utf8'))
    } catch {
      return { kind: 'manifest' }
    }
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) return { kind: 'manifest' }
    if (manifest.schema !== 1 || manifest.channel !== channel) return { kind: 'manifest' }
    if (manifest.release === null) return { kind: 'no-release' }
    if (!validManifest(manifest, channel)) return { kind: 'manifest' }
    return { kind: 'ok', release: manifest.release }
  }
  return { kind: 'unreachable', detail: lastFailure }
}

/**
 * Downloads the encrypted installer: one retry on a network error, timeout or 5xx; the body is bounded
 * to installer.size + 32 and at most 8 MiB + 32. Returns the ciphertext bytes or a failure kind.
 */
async function readInstallerFile({ base, release, key }) {
  const record = release.installer
  const maxBytes = Math.min(record.size + RELEASE_OVERHEAD_BYTES, INSTALLER_MAX_BYTES + RELEASE_OVERHEAD_BYTES)
  if (record.size + RELEASE_OVERHEAD_BYTES > maxBytes) return { kind: 'verify', detail: 'the installer record is larger than the installer limit' }
  const url = `${base}/${record.path}`
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let response
    try {
      response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(INSTALLER_TIMEOUT_MS) })
    } catch {
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      return { kind: 'download', detail: 'the installer download failed or timed out' }
    }
    if (response.status >= 500 && response.status <= 599) {
      await discard(response)
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      return { kind: 'download', detail: `the installer download answered HTTP ${response.status}` }
    }
    if (response.status !== 200) {
      await discard(response)
      return { kind: 'download', detail: `the installer download answered HTTP ${response.status}` }
    }
    const declared = Number(response.headers.get('content-length'))
    const encoding = response.headers.get('content-encoding')
    /* Content-Length is the encoded length under gzip (Pages gzips the encrypted files); only an identity/absent encoding may be pre-checked, and the bounded read below stays the guard. */
    if ((encoding === null || encoding.trim().toLowerCase() === 'identity') && Number.isFinite(declared) && declared > maxBytes) {
      await discard(response)
      return { kind: 'verify', detail: `the installer file is larger than ${maxBytes} bytes` }
    }
    const read = await readLimited(response, maxBytes)
    if (!read.ok && read.tooLarge === true) return { kind: 'verify', detail: `the installer file is larger than ${maxBytes} bytes` }
    if (!read.ok) {
      if (attempt < 2) {
        await sleep(RETRY_DELAY_MS)
        continue
      }
      return { kind: 'download', detail: 'the installer download could not be read' }
    }
    const bytes = read.bytes
    if (bytes.length !== record.size + RELEASE_OVERHEAD_BYTES) {
      return { kind: 'verify', detail: `the installer file is ${bytes.length} bytes, expected ${record.size + RELEASE_OVERHEAD_BYTES}` }
    }
    let plaintext
    try {
      plaintext = decryptReleaseFile({ key, kind: 'installer', version: release.version, ciphertext: bytes })
    } catch {
      return { kind: 'verify', detail: 'the installer file did not verify' }
    }
    if (plaintext.length !== record.size || sha256Bytes(plaintext) !== record.sha256) {
      return { kind: 'verify', detail: 'the installer plaintext size or SHA-256 does not match the release record' }
    }
    return { kind: 'ok', plaintext }
  }
  return { kind: 'download', detail: 'the installer download failed' }
}

/* ---------------------------------------------------------------------------------------------------- */
/* Arguments and entrypoint                                                                             */
/* ---------------------------------------------------------------------------------------------------- */

function parseArgs(argv) {
  const options = { key: undefined, base: undefined, channel: undefined, data: undefined, node: undefined, installer: undefined, help: false }
  const passthrough = []
  const valueOptions = {
    '--key': 'key', '--base': 'base', '--channel': 'channel', '--data': 'data', '--node': 'node', '--installer': 'installer',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--') {
      passthrough.push(...argv.slice(index + 1))
      break
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (hasOwn(valueOptions, arg)) {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`)
      options[valueOptions[arg]] = value
      index += 1
      continue
    }
    /* The first unrecognized token starts the installer's arguments. */
    passthrough.push(...argv.slice(index))
    break
  }
  return { options, passthrough }
}

function defaultDataRoot() {
  if (typeof process.env.CORENESS_DATA === 'string' && process.env.CORENESS_DATA !== '') return resolve(process.env.CORENESS_DATA)
  if (typeof process.env.LOCALAPPDATA === 'string' && process.env.LOCALAPPDATA !== '') return join(process.env.LOCALAPPDATA, 'Coreness')
  return null
}

function say(message) {
  console.error(`Coreness: ${message}`)
}

function usageFailure(message) {
  say(message)
  console.error(USAGE)
  return 2
}

/** Asks for the access token in the same terminal; the typed token may echo and is never logged. */
function promptAccessToken() {
  return new Promise((resolvePrompt) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false })
    let settled = false
    const finish = (answer) => {
      if (settled) return
      settled = true
      try {
        rl.close()
      } catch {
        /* readline is already closed */
      }
      resolvePrompt(typeof answer === 'string' ? answer.trim() : '')
    }
    rl.question('Coreness: enter the access token: ', (answer) => finish(answer))
    rl.once('close', () => finish(''))
  })
}

/** The access token from `--key`, else a non-empty CORENESS_INSTALL_KEY, else a terminal prompt. */
async function resolveAccessToken(options) {
  if (options.key !== undefined) return options.key
  const envKey = process.env.CORENESS_INSTALL_KEY
  if (typeof envKey === 'string' && envKey !== '') return envKey
  return await promptAccessToken()
}

async function run(argv) {
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    if (error instanceof UsageError) return usageFailure(error.message)
    throw error
  }
  const { options, passthrough } = parsed
  if (options.help) {
    console.log(USAGE)
    return 0
  }
  if (options.key !== undefined && !isValidKey(options.key)) return usageFailure('--key needs a non-empty access token of printable ASCII without whitespace')
  if (!isChannel(options.channel)) return usageFailure('--channel must be stable or preview')
  let base
  try {
    base = normalizeBase(options.base ?? DEFAULT_BASE)
  } catch (error) {
    if (error instanceof UsageError) return usageFailure(error.message)
    throw error
  }
  const dataRoot = options.data !== undefined && options.data !== '' ? resolve(options.data) : defaultDataRoot()
  if (dataRoot === null) return usageFailure('--data is required when LOCALAPPDATA is not set')
  const node = options.node !== undefined && options.node !== '' ? options.node : process.execPath
  const installerPath = options.installer !== undefined && options.installer !== '' ? resolve(options.installer) : join(dataRoot, 'installer.mjs')
  const channel = options.channel

  const manifest = await readManifest({ base, channel })
  if (manifest.kind === 'no-release') {
    say('No release is available in this channel.')
    return 1
  }
  if (manifest.kind === 'manifest') {
    say('The update manifest is not valid.')
    return 1
  }
  if (manifest.kind !== 'ok') {
    say('The update files could not be reached.')
    return 1
  }

  /* The token is resolved only after a valid release-bearing manifest, so a missing release never
     asks for a token and a wrong token is refused before the installer is downloaded or saved. */
  const key = await resolveAccessToken(options)
  if (!isValidKey(key)) {
    say('The access token is not valid. Open the current setup link and enter the current access token.')
    return 1
  }
  if (manifest.release.keyId !== releaseKeyId(key)) {
    say('The access token does not match this release. Open the current setup link and enter the current access token.')
    return 1
  }

  const installer = await readInstallerFile({ base, release: manifest.release, key })
  if (installer.kind === 'verify') {
    say('The downloaded installer did not verify.')
    return 1
  }
  if (installer.kind !== 'ok') {
    say('The installer could not be downloaded.')
    return 1
  }

  let tempFile = null
  try {
    mkdirSync(dataRoot, { recursive: true })
    mkdirSync(dirname(installerPath), { recursive: true })
    tempFile = join(dirname(installerPath), `.bootstrap-installer-${process.pid}-${Date.now()}.tmp`)
    writeFileSync(tempFile, installer.plaintext)
    renameSync(tempFile, installerPath)
    tempFile = null
  } catch {
    if (tempFile !== null) {
      try {
        rmSync(tempFile, { force: true })
      } catch {
        /* the temporary file is removed on a best-effort basis */
      }
    }
    say('The installer could not be saved.')
    return 1
  }

  const installerArgs = [
    installerPath,
    '--base', base,
    '--channel', channel,
    '--node', node,
    '--data', dataRoot,
    ...passthrough,
  ]
  const child = spawnSync(process.execPath, installerArgs, { stdio: 'inherit', env: { ...process.env, CORENESS_INSTALL_KEY: key } })
  if (child.error) {
    say('The installer could not be started.')
    return 1
  }
  return typeof child.status === 'number' ? child.status : 1
}

let exitCode = 1
try {
  exitCode = await run(process.argv.slice(2))
} catch (error) {
  say(`FAILED: ${error?.message ?? error}`)
  exitCode = 1
}
process.exitCode = exitCode
