@echo off
setlocal
set "DEST=%APPDATA%\Adobe\CEP\extensions\com.pindrop.panel"
if exist "%DEST%" rmdir /s /q "%DEST%"
echo PinDrop removed. Your downloaded files and settings were kept:
echo   %USERPROFILE%\Downloads\PinDrop
echo   %APPDATA%\PinDrop\settings.json
pause
