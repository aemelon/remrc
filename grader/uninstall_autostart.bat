@echo off
chcp 65001 >nul
setlocal

set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ReMRC_Free_Gemini_CLI.vbs"
if exist "%STARTUP_VBS%" (
  del /f /q "%STARTUP_VBS%"
  echo ✓ 已移除 Windows 开机自启项。
) else (
  echo 未检测到开机自启项（可能已移除）。
)

powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'cli_daemon\.py|cli_vision_proxy\.py|handcam_grader\.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo ✓ 已停止后台守护进程。
pause
