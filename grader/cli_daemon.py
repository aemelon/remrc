"""
Re：幻律杯 — 本机手元审核后台守护进程 (Single-Instance Supervisor)
==========================================================================
开机静默自启，仅托管单一本机审核进程（不开启任何 HTTP 模型代理，严格遵循官方 CLI 规范）：
  - `handcam_grader.py --vision-backend auto --watch`
    （优先使用已配置的官方视觉 API；API 未配或额度耗尽时，本机直接调用未修改的官方 `agy -p` 辅助审片）

特性：
  - 单实例互斥锁（重复启动自动退出，不会产生多开冲突）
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
LOCK_PORT = 48787


def has_cli_ready() -> bool:
    return bool(shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd"))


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
        log("检测到已有 ReMRC 本机审核守护在运行，本次启动自动退出。")
        return

    log("ReMRC 本机手元审核后台守护已启动（直连官方 API / 本机 agy -p，无 HTTP 代理）。")
    grader_proc: subprocess.Popen | None = None

    try:
        while True:
            if has_cli_ready():
                if grader_proc is None or grader_proc.poll() is not None:
                    log("启动多节点手元批阅 (--vision-backend auto --watch：优先官方 API，失败时本机直调 agy -p)...")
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
        if grader_proc is not None and grader_proc.poll() is None:
            try:
                grader_proc.terminate()
            except Exception:
                pass
        try:
            lock_sock.close()
        except Exception:
            pass
        log("ReMRC 本机手元审核后台守护已退出。")


if __name__ == "__main__":
    main()
