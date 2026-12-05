@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ====================================================
echo  Re：幻律杯 (MIRAGE RHYTHM CUP) 微信实时监听与同步桥
echo ====================================================
if not exist "config.json" (
    echo [提示] 尚未检测到 config.json，请先复制 config.example.json 为 config.json 或在网页管理台导出！
    pause
    exit /b 1
)
python wechat_bridge.py
pause
