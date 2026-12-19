@echo off
chcp 65001 >nul
cd /d "%~dp0"
if "%~1"=="--tunnel" (
  where cloudflared >nul 2>nul && start "ReMRC-Tunnel" cmd /k "cloudflared tunnel --url http://127.0.0.1:8787"
)
echo Starting Re:MRC Free Gemini CLI Vision Proxy at http://127.0.0.1:8787/v1 ...
python "%~dp0cli_vision_proxy.py" --host 127.0.0.1 --port 8787 --model gemini-3.8-flash
pause
