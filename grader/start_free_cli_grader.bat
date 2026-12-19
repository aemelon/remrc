@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Starting Re:MRC Free Gemini CLI Grader (--vision-backend cli --watch)...
python "%~dp0handcam_grader.py" --vision-backend cli --watch
pause
