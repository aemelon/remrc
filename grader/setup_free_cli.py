"""
Re：幻律杯 — Antigravity CLI (agy) 全自动免费视觉批阅启动器
(免额外登录、免 API Key、0 扣费、开机静默自启)
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

GRADER_DIR = Path(__file__).resolve().parent


def main() -> None:
    print("=" * 64)
    print("  Re:MRC Antigravity CLI (agy) 全自动后台批阅激活器")
    print("  (复用本机 Antigravity 账号 · 免 API Key · 开机自动运行)")
    print("=" * 64)
    print()

    agy_bin = shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd")
    if not agy_bin:
        print("[1/2] 未检测到 Antigravity CLI (agy)，请先运行：")
        print("      powershell -Command \"irm https://antigravity.google/cli/install.ps1 | iex\"")
        return
    print(f"[1/2] 已检测到官方 Antigravity CLI: {agy_bin}")

    print("[2/2] 正在修复开机自启脚本编码（UTF-16 LE，兼容中文路径）并启动静默后台守护进程…")
    if os.name == "nt":
        import sys as _sys
        startup_dir = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
        if startup_dir.exists():
            pyw = Path(_sys.executable).with_name("pythonw.exe")
            if not pyw.exists():
                pyw = Path(_sys.executable)
            vbs_body = (
                'Set WshShell = CreateObject("WScript.Shell")\r\n'
                f'WshShell.Run """{pyw}"" ""{GRADER_DIR / "cli_daemon.py"}""", 0, False\r\n'
            )
            (startup_dir / "ReMRC_Free_Gemini_CLI.vbs").write_text(vbs_body, encoding="utf-16")
    vbs = GRADER_DIR / "run_silent_background.vbs"
    if os.name == "nt" and vbs.exists():
        subprocess.Popen(["wscript.exe", str(vbs)], cwd=str(GRADER_DIR))
    time.sleep(2.5)

    try:
        with urllib.request.urlopen("http://127.0.0.1:8787/health", timeout=5) as r:
            info = json.loads(r.read().decode("utf-8"))
        print(f"      ✓ 代理已在线: http://127.0.0.1:8787/v1 | 引擎: {info.get('engine')} ({info.get('agy_path')})")
    except Exception as e:
        print(f"      ⚠ 代理端口检测提示: {e}")

    print()
    print("=" * 64)
    print("  ✓ 已全部接管！后台每 30 秒自动批阅手元录像并回写网站，开机自动静默运行。")
    print(f"  - 批阅日志: {GRADER_DIR / 'grader_cli.log'}")
    print(f"  - 代理日志: {GRADER_DIR / 'cli_proxy.log'}")
    print("  - 如需关闭开机自启，双击同目录 uninstall_autostart.bat 即可。")
    print("=" * 64)


if __name__ == "__main__":
    main()
