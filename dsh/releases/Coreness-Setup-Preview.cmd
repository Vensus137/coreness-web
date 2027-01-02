@echo off
title Coreness setup
rem Coreness setup entry. The publish step fills in the delivery address, the release channel and the
rem bootstrap file name below; the file downloads the small bootstrap loader with curl and runs it
rem with the bundled Node. The bootstrap reads the channel manifest, prompts for the access token in
rem this same window, checks it against the release, downloads and decrypts the installer and runs it
rem against the DeepSeek Harness profile.
rem The setup carries no access token; nothing else in this file needs editing.
setlocal EnableExtensions

set "CORENESS_BASE_URL=https://coreness.ru/dsh/releases"
set "CORENESS_CHANNEL=preview"
set "CORENESS_BOOTSTRAP=bootstrap-1122c67bdf29.mjs"
set "CORENESS_EXIT=1"
set "CORENESS_BASE=%CORENESS_BASE_URL%"
if "%CORENESS_BASE:~-1%"=="/" set "CORENESS_BASE=%CORENESS_BASE:~0,-1%"
echo Coreness setup: installing the %CORENESS_CHANNEL% channel.
echo Coreness setup: preparing the installation...

if not defined CORENESS_DATA set "CORENESS_DATA=%LOCALAPPDATA%\Coreness"
if not exist "%CORENESS_DATA%" mkdir "%CORENESS_DATA%" >nul 2>nul
if not exist "%CORENESS_DATA%" goto :no_data

set "CORENESS_NODE_EXE="
if defined CORENESS_NODE if exist "%CORENESS_NODE%" set "CORENESS_NODE_EXE=%CORENESS_NODE%"
if not defined CORENESS_NODE_EXE if exist "%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "CORENESS_NODE_EXE=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if not defined CORENESS_NODE_EXE if exist "%ProgramFiles%\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" set "CORENESS_NODE_EXE=%ProgramFiles%\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if defined CORENESS_NODE_EXE goto :node_found
where node >nul 2>nul
if not errorlevel 1 set "CORENESS_NODE_EXE=node"
if not defined CORENESS_NODE_EXE goto :no_node

:node_found
set "CORENESS_CURL="
where curl.exe >nul 2>nul
if not errorlevel 1 set "CORENESS_CURL=curl.exe"
if defined CORENESS_CURL goto :curl_found
where curl >nul 2>nul
if not errorlevel 1 set "CORENESS_CURL=curl"
if not defined CORENESS_CURL goto :no_curl

:curl_found
set "CORENESS_BOOTSTRAP_DOWNLOAD=%CORENESS_DATA%\bootstrap.download.mjs"
set "CORENESS_BOOTSTRAP_FILE=%CORENESS_DATA%\bootstrap.mjs"
del /Q "%CORENESS_BOOTSTRAP_DOWNLOAD%" >nul 2>nul
echo Coreness setup: downloading the setup loader...
"%CORENESS_CURL%" -f -s -S -L --retry 2 --retry-delay 1 --connect-timeout 15 --max-time 90 -o "%CORENESS_BOOTSTRAP_DOWNLOAD%" "%CORENESS_BASE%/%CORENESS_BOOTSTRAP%"
set "CORENESS_CURL_EXIT=%ERRORLEVEL%"
if not "%CORENESS_CURL_EXIT%"=="0" goto :download_failed
if not exist "%CORENESS_BOOTSTRAP_DOWNLOAD%" goto :download_empty
for %%A in ("%CORENESS_BOOTSTRAP_DOWNLOAD%") do set "CORENESS_BOOTSTRAP_SIZE=%%~zA"
if not defined CORENESS_BOOTSTRAP_SIZE set "CORENESS_BOOTSTRAP_SIZE=0"
if "%CORENESS_BOOTSTRAP_SIZE%"=="0" goto :download_empty
move /Y "%CORENESS_BOOTSTRAP_DOWNLOAD%" "%CORENESS_BOOTSTRAP_FILE%" >nul
if errorlevel 1 goto :save_failed
echo Coreness setup: starting the installer...
"%CORENESS_NODE_EXE%" "%CORENESS_BOOTSTRAP_FILE%" --base "%CORENESS_BASE%" --channel "%CORENESS_CHANNEL%" --node "%CORENESS_NODE_EXE%" --data "%CORENESS_DATA%" %*
set "CORENESS_EXIT=%ERRORLEVEL%"
echo.
if "%CORENESS_EXIT%"=="0" (
  echo Coreness setup: finished.
) else (
  echo Coreness setup: the installer did not complete; exit code %CORENESS_EXIT%.
  echo Coreness setup: read the messages above, fix the problem, then run the setup again.
)
goto :done

:no_data
echo Coreness setup: could not create the data directory "%CORENESS_DATA%".
echo Coreness setup: set CORENESS_DATA to a directory you can write to, then run the setup again.
goto :done

:no_node
echo Coreness setup: DeepSeek Harness was not found on this computer.
echo Coreness setup: install DeepSeek Harness, or set CORENESS_NODE to the Node.js bundled with it, then run the setup again.
goto :done

:no_curl
echo Coreness setup: curl was not found on this computer; the setup needs curl.exe to download the setup loader.
goto :done

:download_failed
echo Coreness setup: could not download the setup loader (curl exit %CORENESS_CURL_EXIT%).
echo Coreness setup: check the connection, then run the setup again.
del /Q "%CORENESS_BOOTSTRAP_DOWNLOAD%" >nul 2>nul
goto :done

:download_empty
echo Coreness setup: the setup loader download produced an empty file.
echo Coreness setup: check the connection, then run the setup again.
del /Q "%CORENESS_BOOTSTRAP_DOWNLOAD%" >nul 2>nul
goto :done

:save_failed
echo Coreness setup: could not save the setup loader to "%CORENESS_BOOTSTRAP_FILE%".
del /Q "%CORENESS_BOOTSTRAP_DOWNLOAD%" >nul 2>nul
goto :done

:done
if not defined CORENESS_NO_PAUSE if not "%CORENESS_EXIT%"=="0" pause
exit /b %CORENESS_EXIT%
