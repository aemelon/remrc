@echo off
chcp 65001 >nul
set "STARTUP_VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ReMRC_Free_Gemini_CLI.vbs"
if exist "%STARTUP_VBS%" (
  del /f /q "%STARTUP_VBS%"
  echo Removed Windows Startup autostart entry.
) else (
  echo Autostart entry not found.
)
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'cli_daemon\.py|handcam_grader\.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo Stopped background Re:MRC grader daemon.
pause
