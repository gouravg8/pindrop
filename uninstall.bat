@echo off
setlocal
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.pinterestdl.panel"
if exist "%DEST%" rmdir /s /q "%DEST%"
echo Pinterest Downloader removed. Your downloaded files and settings were kept:
echo   %USERPROFILE%\Downloads\PinterestDownloader
echo   %APPDATA%\PinterestDownloader\settings.json
pause
