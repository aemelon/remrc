"""
Re：幻律杯 — 免费 Gemini CLI 一键授权 + 后台全自动守护激活器
(由 1_登录Google并立即启动免费批阅.bat 调用，彻底避免 Windows cmd.exe 中文编码乱码)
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
OAUTH_FILE = Path.home() / ".gemini" / "oauth_creds.json"


def main() -> None:
    print("=" * 64)
    print("  Re:MRC 免费 Gemini CLI 一键授权 + 全自动后台守护激活器")
    print("  (个人 Google 账号每日免费 1,000 次 · 0 扣费 · 开机自动运行)")
    print("=" * 64)
    print()

    gemini_bin = shutil.which("gemini") or shutil.which("gemini.cmd")
    if not gemini_bin:
        print("[1/3] 未检测到官方 gemini CLI，正在自动安装 @google/gemini-cli ...")
        npm_bin = shutil.which("npm") or shutil.which("npm.cmd")
        if not npm_bin:
            print("[错误] 未检测到 npm，请先安装 Node.js (https://nodejs.org/)。")
            return
        subprocess.run([npm_bin, "install", "-g", "@google/gemini-cli"], check=False)
        gemini_bin = shutil.which("gemini") or shutil.which("gemini.cmd")
        if not gemini_bin:
            print("[错误] 自动安装失败，请检查网络后重试。")
            return
    print(f"[1/3] 官方 gemini CLI 已就绪: {gemini_bin}")

    if not OAUTH_FILE.exists():
        print()
        print("[2/3] 首次使用需要登录一次你的 Google 账号（仅此一次，后续永久自动续期）：")
        print("      1) 在下方菜单选择「Login with Google」并在弹出的浏览器点击「允许」；")
        print("      2) 看到 Gemini 欢迎界面后，按两次 Ctrl+C 退出交互界面即可继续！")
        print()
        try:
            subprocess.run([gemini_bin], check=False)
        except KeyboardInterrupt:
            pass
    else:
        print("[2/3] 已检测到 Google OAuth 登录凭证，无需重复登录！")

    print()
    print("[3/3] 正在启动静默后台守护进程（手元自动批阅 + 127.0.0.1:8787 免费视觉代理）...")
    vbs = GRADER_DIR / "run_silent_background.vbs"
    if os.name == "nt" and vbs.exists():
        subprocess.Popen(["wscript.exe", str(vbs)], cwd=str(GRADER_DIR))
    time.sleep(2.5)

    try:
        with urllib.request.urlopen("http://127.0.0.1:8787/health", timeout=5) as r:
            info = json.loads(r.read().decode("utf-8"))
        print(f"      ✓ 本地免费代理已在线: http://127.0.0.1:8787/v1 (模型: {info.get('default_model')})")
    except Exception as e:
        print(f"      ⚠ 代理端口检测提示: {e}")

    print()
    print("=" * 64)
    if OAUTH_FILE.exists():
        print("  ✓ 全部已激活！以后每次开机都会在后台全自动运行，无需再打开此窗口。")
    else:
        print("  ⚠ 尚未检测到 Google 登录凭证，请重新双击本脚本并完成浏览器登录授权。")
    print(f"  - 批阅日志: {GRADER_DIR / 'grader_cli.log'}")
    print(f"  - 守护日志: {GRADER_DIR / 'cli_daemon.log'}")
    print("  - 如需关闭开机自启，双击同目录 uninstall_autostart.bat 即可。")
    print("=" * 64)


if __name__ == "__main__":
    main()
