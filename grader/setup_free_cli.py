"""
Re：幻律杯 — Antigravity CLI (agy) 本机手元审核启动器
(直连官方 agy -p，不开启任何 HTTP 模型代理，支持开机静默自启或手动单次执行)
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

GRADER_DIR = Path(__file__).resolve().parent


def main() -> None:
    print("=" * 64)
    print("  Re:MRC 本机手元审核启动器（直连官方 API / agy -p）")
    print("  (不启用任何 OpenAI 转发代理 · 仅限主办方本机审片使用)")
    print("=" * 64)
    print()

    agy_bin = shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd")
    if not agy_bin:
        print("[1/2] 未检测到 Antigravity CLI (agy)，请先运行：")
        print("      powershell -Command \"irm https://antigravity.google/cli/install.ps1 | iex\"")
        return
    print(f"[1/2] 已检测到官方 Antigravity CLI: {agy_bin}")

    print("[2/2] 正在写入 UTF-16 开机自启脚本并启动静默后台审核守护…")
    if os.name == "nt":
        startup_dir = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"
        if startup_dir.exists():
            pyw = Path(sys.executable).with_name("pythonw.exe")
            if not pyw.exists():
                pyw = Path(sys.executable)
            vbs_body = (
                'Set WshShell = CreateObject("WScript.Shell")\r\n'
                f'WshShell.Run """{pyw}"" ""{GRADER_DIR / "cli_daemon.py"}""", 0, False\r\n'
            )
            (startup_dir / "ReMRC_Free_Gemini_CLI.vbs").write_text(vbs_body, encoding="utf-16")
    vbs = GRADER_DIR / "run_silent_background.vbs"
    if os.name == "nt" and vbs.exists():
        subprocess.Popen(["wscript.exe", str(vbs)], cwd=str(GRADER_DIR))
    time.sleep(2.0)

    print()
    print("=" * 64)
    print("  ✓ 已启动本机手元审核守护（仅直调官方 API / agy -p，无任何代理端口）。")
    print(f"  - 审核日志: {GRADER_DIR / 'grader_cli.log'}")
    print("  - 如需改为手动按需审核，双击 uninstall_autostart.bat 停掉后台，之后按需双击 run_once_audit.bat 即可。")
    print("=" * 64)


if __name__ == "__main__":
    main()
