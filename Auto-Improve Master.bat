@echo off
rem Relance le serveur en arriere-plan (port lu dans .env, 4100 par defaut).
set "AIM_PORT=4100"
if exist "%~dp0.env" for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" "%~dp0.env"') do set "AIM_PORT=%%b"
where node >nul 2>nul || (echo Node.js 22+ est introuvable : installe-le depuis https://nodejs.org & pause & exit /b 1)
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %AIM_PORT% -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }; Start-Process -FilePath 'node' -ArgumentList 'server.mjs' -WorkingDirectory '%~dp0' -WindowStyle Hidden"
