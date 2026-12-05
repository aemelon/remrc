@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo  Re：幻律杯 (MIRAGE RHYTHM CUP) 手元九宫格 AI 批阅守护脚本
echo ============================================================
if not exist "config.json" (
    echo [提示] 请先在网页「赛事管理台」导出 grader/config.json 并放到本目录！
    pause
    exit /b 1
)
python handcam_grader.py --watch
pause
