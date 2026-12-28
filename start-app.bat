@echo off
chcp 65001 >nul
cd /d "%~dp0app"
echo Starting Expo Dev Server (Android Expo Go / Web)...
echo Scan QR code with Expo Go on your Android phone, or press W for web preview.
npx expo start
pause
