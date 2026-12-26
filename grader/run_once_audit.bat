@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Running single-pass Re:MRC handcam audit (--vision-backend auto)...
python "%~dp0handcam_grader.py" --vision-backend auto
echo Done.
pause
