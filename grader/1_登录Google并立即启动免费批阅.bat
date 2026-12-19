@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ================================================================
echo   Re:MRC 免费 Gemini CLI 一键授权 + 全自动后台守护激活器
echo   (个人 Google 账号每日免费 1,000 次 · 0 扣费 · 开机自动静默运行)
echo ================================================================
echo.

where gemini >nul 2>nul
if errorlevel 1 (
  echo [1/3] 正在安装官方 @google/gemini-cli ...
  call npm install -g @google/gemini-cli
) else (
  echo [1/3] 官方 gemini CLI 已就绪。
)

if not exist "%USERPROFILE%\.gemini\oauth_creds.json" (
  echo.
  echo [2/3] 首次使用需要在弹出的浏览器中登录一次你的 Google 账号（仅此一次，后续永久自动续期）：
  echo       选择「Login with Google」并在浏览器点「允许」，看到 Gemini 欢迎界面后按两次 Ctrl+C 即可！
  echo.
  call gemini
) else (
  echo [2/3] 已检测到 Google OAuth 登录凭证，无需重复登录！
)

echo.
echo [3/3] 正在启动静默后台守护进程（手元自动批阅 + 127.0.0.1:8787 免费视觉代理）...
wscript.exe "%~dp0run_silent_background.vbs"
timeout /t 2 /nobreak >nul

echo.
echo ================================================================
echo   ✓ 全部已激活！以后每次开机都会在后台全自动运行，无需再打开此窗口。
echo   - 批阅日志: %~dp0grader_cli.log
echo   - 代理地址: http://127.0.0.1:8787/v1 (模型: gemini-3.8-flash)
echo   - 如需关闭开机自启，双击同目录 uninstall_autostart.bat 即可。
echo ================================================================
pause
