@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Tide - Local Paper Trading
pushd "%~dp0" || exit /b 1
set "TIDE_PY="
set "TIDE_FLAGS="
set "TIDE_PROBE=import sys, sqlite3; sys.exit(sys.version_info < (3, 11))"
set "PYLAUNCHER_ALLOW_INSTALL="
set "PYLAUNCHER_ALWAYS_INSTALL="

rem Search PATH only. Probe the selected interpreter before starting the server.
for /f "delims=" %%P in ('%SystemRoot%\System32\where.exe $PATH:py.exe 2^>nul') do (
    "%%P" -3 -I -B -c "%TIDE_PROBE%" >nul 2>nul && (
        set "TIDE_PY=%%P"
        set "TIDE_FLAGS=-3"
        goto run
    )
)

rem Skip the Microsoft Store shortcut even if it comes first on PATH.
for /f "delims=" %%P in ('%SystemRoot%\System32\where.exe $PATH:python.exe 2^>nul') do (
    if /i not "%%~dpP"=="%LOCALAPPDATA%\Microsoft\WindowsApps\" (
        "%%P" -I -B -c "%TIDE_PROBE%" >nul 2>nul && (
            set "TIDE_PY=%%P"
            goto run
        )
    )
)

rem Optional bundled interpreter for machines with Codex installed.
set "TIDE_RUNTIME="
set "TIDE_SELECTOR=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\selected-framework"
if not exist "%TIDE_SELECTOR%" goto missing
set /p TIDE_RUNTIME=<"%TIDE_SELECTOR%"
if not defined TIDE_RUNTIME goto missing
set "TIDE_PY=%TIDE_RUNTIME%\dependencies\python\python.exe"
if not exist "%TIDE_PY%" goto missing
"%TIDE_PY%" -I -B -c "%TIDE_PROBE%" >nul 2>nul || goto missing

:run
"%TIDE_PY%" %TIDE_FLAGS% -B -X utf8 server.py %*
if errorlevel 1 goto failed
popd
exit /b 0

:missing
echo Tide needs Python 3.11 or newer with SQLite.
echo Install Python with the py launcher or add python.exe to PATH.
echo https://www.python.org/downloads/windows/
goto stop

:failed
echo Unable to start Tide. Check the messages above.
:stop
popd
pause
exit /b 1
