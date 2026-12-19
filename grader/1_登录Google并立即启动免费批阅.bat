@echo off
chcp 65001 >nul
cd /d "%~dp0"
python "%~dp0setup_free_cli.py"
pause
