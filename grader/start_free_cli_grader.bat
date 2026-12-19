@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ================================================================
echo   Re:MRC 免费 Gemini CLI 手元自动批阅一键启动器 (0扣费守护模式)
echo ================================================================
echo.

where gemini >nul 2>nul
if errorlevel 1 (
  echo [1/2] 正在自动安装官方 @google/gemini-cli ...
  call npm install -g @google/gemini-cli
)

echo [2/2] 启动多节点 (>=12帧) 自动批阅守护进程 (通道: 免费 Gemini CLI)...
python handcam_grader.py --vision-backend cli --watch
pause
