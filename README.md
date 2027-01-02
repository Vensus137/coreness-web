# Coreness — the studio site

The source of [coreness.ru](https://coreness.ru): a bilingual one-page site for **Coreness — an independent studio of digital products and applied AI**. The page is a poster: the slogan, a product still life, four visual etudes under “Scale”, the approach, and a dark contact band that leads to Telegram.

The site is static: HTML, one shared stylesheet, one small script for the tabs, and two link-preview cards. There is no build step, no framework, no external requests, and no font downloads.

GitHub Pages serves the site from the `gh-pages` branch; this branch keeps the note and the licence.

## Files

- `index.html` — the Russian version, served at `/`;
- `en/index.html` — the English version, served at `/en/`;
- `assets/site.css` — the shared visual layer for both versions;
- `assets/site.js` — the WAI-ARIA tabs of the “Scale” block (progressive enhancement; without JavaScript all four panels read in order);
- `og/ru.png`, `og/en.png` — 1200×630 link-preview cards for each language;
- `favicon.svg` — the mark;
- `CNAME`, `robots.txt`, `sitemap.xml` — the domain, the crawlers, and both language addresses with `hreflang` alternatives;
- `dsh/releases/` — the product’s static release files (channel manifests, release records, encrypted archive and installer, bootstrap, setup files), published separately under `/dsh/releases/`; the studio page itself has no download link.

`main` holds this note and `LICENSE`; `gh-pages` holds the site above and the product release files under `dsh/releases/`.

## Language choice

`/` is Russian and `/en/` is English. A small inline script in the `<head>` of each page decides where a visitor lands and runs before the page paints:

- On a first visit to `/`, the first browser language (`navigator.languages[0]`, falling back to `navigator.language`) is checked: a value starting with `en` goes to `/en/`; anything else, an empty value, or an unavailable one stays on Russian.
- A manual choice is stored in `localStorage` under `coreness:lang` and outranks the browser language on later visits to `/`. A direct visit to `/en/` always shows English and never overwrites the stored choice.
- `?lang=ru` and `?lang=en` switch the language and store the choice. `/?lang=en` goes to `/en/?lang=en`; `/en/?lang=ru` stores `ru` and returns to `/?lang=ru`, so an English browser cannot loop.
- The `RU / EN` links in the header carry file-safe `href`s: on the Russian page the English link is `en/index.html?lang=en` and the current Russian link is `?lang=ru`; on the English page the Russian link is `../index.html?lang=ru` and the current English link is `?lang=en`. They work without JavaScript, from disk, in a new tab, or when copied. A plain left click is intercepted by the inline script and sent to the clean address on HTTP: on the Russian page the English link goes to `en/?lang=en` and the current Russian link stays at `?lang=ru`; on the English page the Russian link goes to `../?lang=ru` and the current English link stays at `?lang=en`. Modified clicks (Ctrl/Cmd/Shift/Alt, middle button) are not intercepted and follow the static `href`. The current language is marked with `aria-current` and `lang`; its link points to the same page with `?lang=…`.
- Without JavaScript, `/` is Russian, `/en/` is English, and the language links stay ordinary links. `localStorage` access is wrapped in `try/catch`, so blocked storage does not break detection.

When the pages are opened from disk (`file://`), the inline script redirects between `index.html` and `en/index.html`. The language links already carry file-safe `href`s, so they work from disk with or without JavaScript, including in a new tab. Serving over HTTP is still the way to follow the root and `/en/` addresses as written.

## View locally

Run the command from the root of the site checkout — the `gh-pages` branch or a working copy of `rebuild`, where `index.html`, `en/`, and `assets/` live. `main` holds only this note and the licence, so there is nothing to serve from it.

```
python -m http.server 8000
```

Then open `http://localhost:8000/` for Russian and `http://localhost:8000/en/` for English. No build step is needed; opening `index.html` from disk shows the same pages.

## Editing both versions

The two language versions are complete standalone documents; there is no generator and no shared text file. A change to copy, links, or structure goes into both `index.html` and `en/index.html` in one pass. Keep these in step:

- section ids `scale`, `approach`, `contact` and the tab keys `process`, `assistant`, `interface`, `product`, with the same panel ids and `aria-controls` / `aria-labelledby` wiring;
- the same external link — Telegram `https://t.me/Vensus137` — in the header, hero, contact band, and footer, with `target="_blank" rel="noopener"` and corresponding aria wording in each language (the labels are localized, not copied verbatim);
- the `[data-lang-switch]` group: two `[data-lang]` links with file-safe `href`s (Russian page: `?lang=ru` and `en/index.html?lang=en`; English page: `../index.html?lang=ru` and `?lang=en`), the current one marked with `aria-current="true"`; the Russian link is labelled `RU — русская версия` (`lang="ru"`) and the English one `EN — English version` (`lang="en"`) on both pages;
- the two inline `<head>` scripts, which differ by design: the root script reads `localStorage`, detects the browser language, and applies `?lang=`; the English script stores `?lang=en` and sends `?lang=ru` back to the root; both intercept plain clicks on the language links. Edit them together when the language rules change;
- each page’s `<html lang>`, `<title>`, `description`, `canonical`, `hreflang` alternates, Open Graph and Twitter metadata, and the `og:image` that matches the language;
- the hero product still life and the Quiet House scene: they tell one booking story. The wordmark `Тихий дом.` / `The Quiet House.` (with the terracotta dot), the guests `2 взрослых` / `2 adults`, the dates `12–14 июня` / `Jun 12–14`, and the `Забронировать` / `Book now` button stay in step; the availability chip appears only in the scene (`Свободно 12–14 июня` / `Available · Jun 12–14`), because the hero card has no room for it beside the wordmark. Change one, change the other;
- the editorial notes above “Scale” and “Approach” (`Суть` / `The point`), whose terracotta italics live in `<em>`, and the italic payoffs in the section and principle headings: in the principles they are `<em>` in terracotta, while in the section `h2` they are `<span class="h-line h-line--em">` (ink; the contact band uses the bright accent); the two languages mirror each other;
- the contact band: heading, invite, `Обсудить продукт` / `Discuss your product`, signature, and the arch-sun emblem form one three-zone composition. The emblem is decorative (`aria-hidden`), has its own grid zone, and never sits over text;
- the visual copy inside the four scenes (statuses, micro-labels, fictional names), the hero mini-card, and the section text, so both languages tell the same story. The hero still life and the four scenes are illustrations: there are no headings, links, or buttons inside them; each carries `role="img"` with a descriptive `aria-label`, and the etude caption sits outside its figure.

`assets/site.css` is shared. Language-specific typography is scoped with `html[lang="en"]` for the English hero title, for the wordmark and heading inside the hero mini-card, and for the Quiet House title, where the longer English strings need a smaller size (the Quiet House title is sized to hold two lines on desktop, three on small screens); `html[lang="ru"]` adds the clearance before the second Russian hero line, so the Russian descender in «Красиво.» clears «Умно.» without loosening the English slogan. The contact heading fits with the shared rules. `assets/site.js` only handles the tabs and needs no per-language edits.

The link-preview cards are static PNGs: `og/ru.png` and `og/en.png`. They repeat the page’s palette and the hero still life. The still life and the card text (slogan, studio line, URL) are baked into the PNG, so replace both 1200×630 files together when the still life, wordmark, slogan, or card design changes, and update `og:image:alt` if the wording moves.

Before calling an edit done, read both pages at 360, 390, 768, 1024 and 1440 px with JavaScript on and off, and check that the language switch (plain click and no-JS) and the tabs still work in both versions.

## Links

- [Telegram](https://t.me/Vensus137) — where the studio is contacted

MIT License — [LICENSE](LICENSE).
