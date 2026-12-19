@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ================================================================
echo   Re:MRC 免费 Gemini CLI 视觉代理一键启动器 (1000次/天 · 0扣费)
echo   默认模型下限: gemini-3.8-flash / gemini-4-hydrogen
echo ================================================================
echo.

where gemini >nul 2>nul
if errorlevel 1 (
  echo [1/3] 未检测到官方 gemini CLI，正在自动安装 @google/gemini-cli ...
  call npm install -g @google/gemini-cli
  if errorlevel 1 (
    echo [错误] 自动安装失败，请先确认已安装 Node.js (https://nodejs.org/) 后重试。
    pause
    exit /b 1
  )
) else (
  echo [1/3] 已检测到官方 gemini CLI。
)

if not exist "%USERPROFILE%\.gemini\oauth_creds.json" (
  echo.
  echo [2/3] 首次使用请登录个人 Google 账号（免费 1000 次/天，不扣银行卡）：
  echo       浏览器弹出授权完成后，回到命令行按 Ctrl+C 退出交互界面即可继续！
  echo.
  call gemini
) else (
  echo [2/3] 已检测到 Google 账号 OAuth 登录凭证。
)

echo.
if "%~1"=="--tunnel" (
  where cloudflared >nul 2>nul
  if errorlevel 1 (
    echo [提示] 未安装 cloudflared，仅启动本地代理 http://127.0.0.1:8787/v1
    echo        如需暴露 HTTPS 给云端 Supabase /recognize，可运行: winget install Cloudflare.cloudflared
  ) else (
    echo [3/3] 正在开启免费 Cloudflare Quick Tunnel，请将下方 *.trycloudflare.com/v1 填入 Supabase Secrets VISION_BASE_URL ...
    start "ReMRC-Cloudflare-Tunnel" cmd /k "cloudflared tunnel --url http://127.0.0.1:8787"
  )
) else (
  echo [3/3] 正在启动本地 OpenAI 兼容视觉代理: http://127.0.0.1:8787/v1
  echo       提示：如需让云端网站 /recognize 也白嫖本机免费 CLI，请双击或运行: start_gemini_cli_proxy.bat --tunnel
)
echo.

python cli_vision_proxy.py --host 127.0.0.1 --port 8787 --model gemini-3.8-flash
pause
