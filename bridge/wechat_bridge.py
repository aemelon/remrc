"""
Re：幻律杯 (MIRAGE RHYTHM CUP) — Windows 微信群 / 私聊实时监听与 GitHub 同步桥
================================================================================
让「玩家在微信群或私聊发 Phigros 成绩图 -> 托管在 GitHub Pages 的网页即时更新」真正跑通！

支持三种安全、无注入风险的监听模式（在 bridge/config.json 中设置 listen_mode）：
  1. "wxauto"      — 调用 Windows 官方 UI Automation（wxauto）监听指定微信群与私聊图片消息
                     自动获取发送者昵称 + 群名 + 原图，并可选自动回执
  2. "dat_watcher" — 零 UI 侵入：监听 Windows PC 微信本地图片缓存（MsgAttach / Image/*.dat）
                     自动 XOR 解密微信 .dat 图片并识别（微信最小化也能工作）
  3. "folder"      — 监听本地文件夹 ./inbox_images（方便手动拖图或对接任意微信机器人）

同时内置轻量 HTTP Webhook（默认关闭或配置 webhook_port 启用），支持 Gewechat / NapCat / WeChatFerry 推送。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, Optional, Set, Tuple

from phigros_parser import PhigrosChartDB, build_tournament_entries, guess_mime, recognize_image_via_vision

BRIDGE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BRIDGE_DIR.parent
CHARTS_PATH = REPO_ROOT / "data" / "charts.json"
LOCAL_TOURNAMENT_PATH = REPO_ROOT / "data" / "tournament.json"
CONFIG_PATH = BRIDGE_DIR / "config.json"

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def log(msg: str) -> None:
    ts = datetime.now().strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


# ---------------------------------------------------------------------------
# WeChat PC .dat XOR Decryptor (WeChat 3.x cache images)
# ---------------------------------------------------------------------------
IMAGE_SIGNATURES = [
    (bytes([0xFF, 0xD8, 0xFF]), "image/jpeg"),
    (bytes([0x89, 0x50, 0x4E, 0x47]), "image/png"),
    (bytes([0x47, 0x49, 0x46, 0x38]), "image/gif"),
    (bytes([0x52, 0x49, 0x46, 0x46]), "image/webp"),
]


def decrypt_wechat_dat(raw: bytes) -> Optional[Tuple[bytes, str]]:
    if len(raw) < 16:
        return None
    # Check if already plaintext image
    for sig, mime in IMAGE_SIGNATURES:
        if raw.startswith(sig):
            return raw, mime
    # Try single-byte XOR key (standard WeChat 3.x .dat encryption)
    for sig, mime in IMAGE_SIGNATURES:
        key = raw[0] ^ sig[0]
        if all((raw[i] ^ key) == sig[i] for i in range(len(sig))):
            decrypted = bytes(b ^ key for b in raw)
            return decrypted, mime
    return None


def find_wechat_files_dir(configured: str) -> Optional[Path]:
    if configured and configured.upper() != "AUTO":
        p = Path(configured)
        return p if p.exists() else None
    docs = Path.home() / "Documents"
    for candidate in (docs / "WeChat Files", docs / "xwechat_files"):
        if candidate.exists():
            return candidate
    return None


# ---------------------------------------------------------------------------
# GitHub Contents API Read / Write (Instant Sync)
# ---------------------------------------------------------------------------
class GithubDataSync:
    def __init__(self, gh_cfg: Dict[str, Any]):
        self.owner = (gh_cfg.get("owner") or "").strip()
        self.repo = (gh_cfg.get("repo") or "").strip()
        self.branch = (gh_cfg.get("branch") or "main").strip()
        self.data_path = (gh_cfg.get("data_path") or "data/tournament.json").strip()
        self.token = (gh_cfg.get("token") or "").strip()
        self.enabled = bool(self.owner and self.repo and self.token)

    def _headers(self) -> Dict[str, str]:
        return {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
            "User-Agent": "reMRC-bridge/1.0",
        }

    def fetch_tournament(self) -> Tuple[Dict[str, Any], Optional[str]]:
        if self.enabled:
            url = f"https://api.github.com/repos/{self.owner}/{self.repo}/contents/{self.data_path}?ref={self.branch}"
            req = urllib.request.Request(url, headers=self._headers())
            with urllib.request.urlopen(req, timeout=20) as resp:
                meta = json.loads(resp.read().decode("utf-8"))
                content = base64.b64decode(meta["content"]).decode("utf-8")
                return json.loads(content), meta["sha"]
        # Fallback to local file
        return json.loads(LOCAL_TOURNAMENT_PATH.read_text(encoding="utf-8")), None

    def save_tournament(self, data: Dict[str, Any], sha: Optional[str], commit_msg: str) -> None:
        data.setdefault("meta", {})
        data["meta"]["updatedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        data["meta"]["revision"] = int(data["meta"].get("revision") or 0) + 1
        pretty = json.dumps(data, ensure_ascii=False, indent=2)

        # Always keep local mirror updated
        LOCAL_TOURNAMENT_PATH.write_text(pretty, encoding="utf-8")

        if not self.enabled:
            log("未配置 GitHub Token，已更新本地 data/tournament.json（未推送远端）")
            return

        url = f"https://api.github.com/repos/{self.owner}/{self.repo}/contents/{self.data_path}"
        payload: Dict[str, Any] = {
            "message": commit_msg,
            "content": base64.b64encode(pretty.encode("utf-8")).decode("ascii"),
            "branch": self.branch,
        }
        if sha:
            payload["sha"] = sha

        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers=self._headers(),
            method="PUT",
        )
        with urllib.request.urlopen(req, timeout=25) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            log(f"已实时推送至 GitHub ({self.owner}/{self.repo}) commit: {res.get('commit', {}).get('sha', '')[:7]}")


# ---------------------------------------------------------------------------
# Core Image Processor Pipeline
# ---------------------------------------------------------------------------
class ScorePipeline:
    def __init__(self, cfg: Dict[str, Any]):
        self.cfg = cfg
        self.db = PhigrosChartDB(CHARTS_PATH)
        self.gh = GithubDataSync(cfg.get("github") or {})
        self.seen_hashes: Set[str] = set()
        self.lock = threading.Lock()
        log(f"已加载 Phigros 官方定数库：{len(self.db.charts)} 首曲目")
        log(f"GitHub 实时推送：{'已启用 (' + self.gh.owner + '/' + self.gh.repo + ')' if self.gh.enabled else '本地模式（未填 Token）'}")

    def process_image_bytes(self, raw_bytes: bytes, mime: str, sender: str = "", chat: str = "") -> Optional[str]:
        digest = hashlib.sha256(raw_bytes).hexdigest()
        with self.lock:
            if digest in self.seen_hashes:
                return None
            self.seen_hashes.add(digest)

        log(f"收到图片 [{chat or '未知来源'} / {sender or '未知发送者'}]，正在调用 Phigros 识别引擎…")
        try:
            parsed = recognize_image_via_vision(raw_bytes, mime, self.cfg.get("vision_api") or {}, self.db)
        except Exception as e:
            log(f"识别出错: {e}")
            return None

        if not parsed.get("isPhigrosResult"):
            log("判定为非 Phigros 结算图，已自动忽略。")
            return None

        with self.lock:
            tournament, sha = self.gh.fetch_tournament()
            verified, pending = build_tournament_entries(parsed, tournament, sender, chat)

            if not self.cfg.get("auto_approve_if_verified", True):
                for v in verified:
                    v["status"] = "pending"
                pending.extend(verified)
                verified = []

            tournament.setdefault("submissions", []).extend(verified)
            tournament.setdefault("pendingQueue", []).extend(pending)

            summary_parts = [f"{e['song']}({e['difficulty']} {e['constant']}) rks={e['singleRks']:.4f}" for e in (verified + pending)]
            commit_msg = f"feat(wechat): {sender or parsed.get('playerName') or 'player'} -> {', '.join(summary_parts)[:90]}"

            try:
                self.gh.save_tournament(tournament, sha, commit_msg)
            except urllib.error.HTTPError as e:
                if e.code == 409:
                    # Retry once on SHA conflict
                    tournament2, sha2 = self.gh.fetch_tournament()
                    tournament2.setdefault("submissions", []).extend(verified)
                    tournament2.setdefault("pendingQueue", []).extend(pending)
                    self.gh.save_tournament(tournament2, sha2, commit_msg)
                else:
                    raise

            receipt = (
                f"[Re：幻律杯] 已识别 {len(verified)} 条入榜"
                + (f" / {len(pending)} 条待审核" if pending else "")
                + "：" + "；".join(summary_parts)
            )
            log(receipt)
            return receipt


# ---------------------------------------------------------------------------
# Listener Modes
# ---------------------------------------------------------------------------
def run_wxauto_listener(pipeline: ScorePipeline, cfg: Dict[str, Any]) -> None:
    try:
        from wxauto import WeChat
    except ImportError:
        log("未安装 wxauto，请先运行: pip install wxauto（或切换 listen_mode 为 dat_watcher / folder）")
        return

    wx = WeChat()
    monitored = cfg.get("monitored_chats") or []
    reply_enabled = bool(cfg.get("auto_reply_in_wechat", False))
    download_dir = BRIDGE_DIR / "_wxauto_downloads"
    download_dir.mkdir(exist_ok=True)

    for chat_name in monitored:
        try:
            wx.AddListenChat(who=chat_name, savepic=True)
            log(f"已开始监听微信会话：{chat_name}")
        except Exception as e:
            log(f"添加监听会话 '{chat_name}' 失败：{e}")

    log("wxauto 监听循环运行中（按 Ctrl+C 退出）…")
    while True:
        try:
            msgs = wx.GetListenMessage()
            for chat, msg_list in (msgs or {}).items():
                chat_title = getattr(chat, "who", str(chat))
                for m in msg_list:
                    content = str(getattr(m, "content", "") or "")
                    sender = str(getattr(m, "sender", "") or "")
                    p = Path(content)
                    if p.is_file() and p.suffix.lower() in IMAGE_EXTS:
                        receipt = pipeline.process_image_bytes(p.read_bytes(), guess_mime(p), sender=sender, chat=chat_title)
                        if receipt and reply_enabled:
                            try:
                                chat.SendMsg(receipt)
                            except Exception as re_err:
                                log(f"微信回执发送失败：{re_err}")
        except KeyboardInterrupt:
            break
        except Exception as e:
            log(f"wxauto 轮询异常：{e}")
        time.sleep(float(cfg.get("poll_interval_seconds", 2.0)))


def run_dat_watcher(pipeline: ScorePipeline, cfg: Dict[str, Any]) -> None:
    root = find_wechat_files_dir(cfg.get("wechat_files_dir", "AUTO"))
    if not root:
        log("未找到微信本地缓存目录（WeChat Files / xwechat_files），请在 config.json 手动填写 wechat_files_dir")
        return

    log(f"正在监听微信本地图片缓存：{root}")
    started_at = time.time()
    seen_files: Set[str] = set()

    while True:
        try:
            for dirpath, _, filenames in os.walk(root):
                if "Image" not in dirpath and "MsgAttach" not in dirpath and "Thumb" in dirpath:
                    continue
                for fn in filenames:
                    low = fn.lower()
                    if not (low.endswith(".dat") or Path(fn).suffix.lower() in IMAGE_EXTS):
                        continue
                    fp = Path(dirpath) / fn
                    key = str(fp)
                    if key in seen_files:
                        continue
                    try:
                        st = fp.stat()
                    except OSError:
                        continue
                    if st.st_mtime < started_at - 3:
                        seen_files.add(key)
                        continue
                    if st.st_size < 15_000:  # skip tiny thumbnails/icons
                        continue
                    seen_files.add(key)
                    time.sleep(0.4)  # wait for WeChat to finish flushing file
                    raw = fp.read_bytes()
                    dec = decrypt_wechat_dat(raw)
                    if dec:
                        img_bytes, mime = dec
                        pipeline.process_image_bytes(img_bytes, mime, sender="", chat="微信缓存监听")
        except KeyboardInterrupt:
            break
        except Exception as e:
            log(f"缓存扫描异常：{e}")
        time.sleep(float(cfg.get("poll_interval_seconds", 2.5)))


def run_folder_watcher(pipeline: ScorePipeline, cfg: Dict[str, Any]) -> None:
    folder = (BRIDGE_DIR / (cfg.get("watch_drop_folder") or "./inbox_images")).resolve()
    folder.mkdir(parents=True, exist_ok=True)
    log(f"正在监听本地投递目录：{folder}（将成绩图拖入此处即可自动识别并更新榜单）")
    seen: Set[str] = set()
    for p in folder.iterdir():
        if p.is_file():
            seen.add(str(p))

    while True:
        try:
            for p in folder.iterdir():
                if not p.is_file() or p.suffix.lower() not in IMAGE_EXTS:
                    continue
                if str(p) in seen:
                    continue
                seen.add(str(p))
                time.sleep(0.3)
                # Filename convention optional: "选手名_xxx.png"
                sender_hint = p.stem.split("_")[0] if "_" in p.stem else ""
                pipeline.process_image_bytes(p.read_bytes(), guess_mime(p), sender=sender_hint, chat="本地目录")
        except KeyboardInterrupt:
            break
        except Exception as e:
            log(f"目录监听异常：{e}")
        time.sleep(1.5)


def start_webhook_server(pipeline: ScorePipeline, port: int) -> None:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/ingest":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            img_bytes = base64.b64decode(body["image_base64"])
            mime = body.get("mime_type", "image/jpeg")
            receipt = pipeline.process_image_bytes(
                img_bytes, mime,
                sender=body.get("sender", ""),
                chat=body.get("chat", "Webhook"),
            )
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(json.dumps({"ok": True, "receipt": receipt}, ensure_ascii=False).encode("utf-8"))

        def log_message(self, format, *args):
            return

    server = HTTPServer(("127.0.0.1", port), Handler)
    log(f"HTTP Webhook 已启动：http://127.0.0.1:{port}/ingest")
    threading.Thread(target=server.serve_forever, daemon=True).start()


def main() -> None:
    if not CONFIG_PATH.exists():
        log(f"未找到配置文件 {CONFIG_PATH}。")
        log("请复制 bridge/config.example.json 为 bridge/config.json（或在网页管理台一键导出），填写后重新启动。")
        sys.exit(1)

    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    pipeline = ScorePipeline(cfg)

    webhook_port = int(cfg.get("webhook_port") or 0)
    if webhook_port > 0:
        start_webhook_server(pipeline, webhook_port)

    mode = (cfg.get("listen_mode") or "folder").lower()
    log(f"启动监听模式：{mode}")
    if mode == "wxauto":
        run_wxauto_listener(pipeline, cfg)
    elif mode == "dat_watcher":
        run_dat_watcher(pipeline, cfg)
    else:
        run_folder_watcher(pipeline, cfg)


if __name__ == "__main__":
    main()
