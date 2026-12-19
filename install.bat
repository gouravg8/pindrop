@echo off
setlocal
title Pinterest Downloader - Install
set "EXT_ID=com.pinterestdl.panel"
set "DEST=%APPDATA%\Adobe\CEP\extensions\%EXT_ID%"
set "SRC=%~dp0"

echo.
echo  Installing Pinterest Downloader for Premiere Pro...
echo.

rem Allow unsigned (personal) extensions for Premiere 2022-2026 (CEP 11, 12, 13).
for %%V in (11 12 13) do (
  reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
)

if exist "%DEST%" rmdir /s /q "%DEST%"
robocopy "%SRC:~0,-1%" "%DEST%" /E /NFL /NDL /NJH /NJS /NP /XD .git .github scripts /XF install.bat uninstall.bat >nul
if %ERRORLEVEL% GEQ 8 (
  echo  Copy failed. Close Premiere Pro and try again.
  pause
  exit /b 1
)

echo  Done. Installed to:
echo    %DEST%
echo.
echo  Restart Premiere Pro, then open:  Window ^> Extensions ^> Pinterest Downloader
echo.
pause
