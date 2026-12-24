"""
Re：幻律杯 — 免费 Gemini CLI 全自动后台守护进程 (Single-Instance Supervisor)
==========================================================================
开机静默自启，自动托管以下两个免费组件（0 扣费，1,000 次/天，模型下限 >= gemini-3.8-flash）：
  1. `cli_vision_proxy.py` (127.0.0.1:8787 OpenAI 兼容视觉代理)
  2. `handcam_grader.py --vision-backend cli --watch` (每 30s 自动轮询 Supabase 待审手元并回写)

特性：
  - 单实例互斥锁（重复启动自动退出，不会产生多开冲突）
  - 若尚未完成首次 Google 账号 OAuth 登录，低耗等待，登录完成后 15 秒内自动接管
  - 子进程异常退出自动延迟重启，日志自动写入 grader/cli_daemon.log（超 2MB 自动截断）
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

GRADER_DIR = Path(__file__).resolve().parent
LOG_FILE = GRADER_DIR / "cli_daemon.log"
OAUTH_FILE = Path.home() / ".gemini" / "oauth_creds.json"
LOCK_PORT = 48787


def has_cli_ready() -> bool:
    if shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd"):
        return True
    return OAUTH_FILE.exists()


def log(msg: str) -> None:
    try:
        if LOG_FILE.exists() and LOG_FILE.stat().st_size > 2_000_000:
            LOG_FILE.write_text("", encoding="utf-8")
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with LOG_FILE.open("a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def acquire_single_instance_lock() -> socket.socket | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", LOCK_PORT))
        s.listen(1)
        return s
    except OSError:
        s.close()
        return None


def spawn_child(script_name: str, extra_args: list[str], log_name: str) -> subprocess.Popen:
    log_path = GRADER_DIR / log_name
    if log_path.exists() and log_path.stat().st_size > 2_000_000:
        log_path.write_text("", encoding="utf-8")
    f = log_path.open("a", encoding="utf-8")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    py = sys.executable
    if os.name == "nt" and py.lower().endswith("pythonw.exe"):
        # Use python.exe with CREATE_NO_WINDOW so child stdout/stderr flush cleanly to log file
        cand = Path(py).with_name("python.exe")
        if cand.exists():
            py = str(cand)
    child_env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    return subprocess.Popen(
        [py, "-u", str(GRADER_DIR / script_name), *extra_args],
        cwd=str(GRADER_DIR),
        env=child_env,
        stdout=f,
        stderr=subprocess.STDOUT,
        creationflags=flags,
    )


def main() -> None:
    lock_sock = acquire_single_instance_lock()
    if lock_sock is None:
        log("检测到已有 ReMRC 免费 Gemini CLI 后台守护在运行，本次启动自动退出。")
        return

    log("ReMRC 免费 Gemini CLI 全自动后台守护已启动。")
    proxy_proc: subprocess.Popen | None = None
    grader_proc: subprocess.Popen | None = None

    try:
        while True:
            # Always keep local proxy alive (even before OAuth finishes, /health works)
            if proxy_proc is None or proxy_proc.poll() is not None:
                log("启动本地免费 Gemini CLI 视觉代理 (127.0.0.1:8787)...")
                proxy_proc = spawn_child(
                    "cli_vision_proxy.py",
                    ["--host", "127.0.0.1", "--port", "8787", "--model", "gemini-3.8-flash"],
                    "cli_proxy.log",
                )

            # Start handcam grader in auto mode: prioritize configured API, auto-fallback to Antigravity CLI (agy)
            if has_cli_ready():
                if grader_proc is None or grader_proc.poll() is not None:
                    log("启动多节点手元全自动批阅 (--vision-backend auto --watch：优先 API，额度用完/失败自动切 agy)...")
                    grader_proc = spawn_child(
                        "handcam_grader.py",
                        ["--vision-backend", "auto", "--watch"],
                        "grader_cli.log",
                    )
            else:
                if grader_proc is not None and grader_proc.poll() is None:
                    grader_proc.terminate()
                    grader_proc = None

            time.sleep(15)
    except KeyboardInterrupt:
        pass
    finally:
        for p in (proxy_proc, grader_proc):
            if p is not None and p.poll() is None:
                try:
                    p.terminate()
                except Exception:
                    pass
        try:
            lock_sock.close()
        except Exception:
            pass
        log("ReMRC 免费 Gemini CLI 后台守护已退出。")


if __name__ == "__main__":
    main()
