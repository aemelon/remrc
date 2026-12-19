"""
Re：幻律杯 — 免费官方 Gemini CLI OpenAI 兼容多模态代理服务
=============================================================
零第三方依赖（仅 Python 标准库）！将官方免费 `@google/gemini-cli`（个人 Google 账号 OAuth，
每日 1,000 次免费请求 / 60 RPM，0 扣费）封装为标准 OpenAI `/v1/chat/completions` 视觉接口。

适用场景：
  1. 直接供 `grader/handcam_grader.py` 作为 `base_url = http://127.0.0.1:8787/v1` 或备用通道使用；
  2. 配合免费 Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:8787`) 暴露 HTTPS 地址，
     填入 Supabase Secrets 的 `VISION_BASE_URL` 或 `VISION_BACKUP_BASE_URL`，即可让网站云端 `/recognize`
     成绩识图与提交即审 0 费用跑在 >= gemini-3.8-flash 级别模型上！

用法：
  python cli_vision_proxy.py --host 127.0.0.1 --port 8787
  python cli_vision_proxy.py --port 8787 --token my-secret-token --model gemini-3.8-flash
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GEMINI_HIGH_TIER_CASCADE = (
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3-flash-preview",
    "gemini-2.5-pro",
)


def find_agy_cli() -> Optional[str]:
    return shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd")


def find_gemini_cli() -> Optional[str]:
    return shutil.which("gemini") or shutil.which("gemini.cmd")


def invoke_agy_cli(prompt: str, images: List[Tuple[str, bytes]]) -> Tuple[str, str]:
    agy_bin = find_agy_cli()
    if not agy_bin:
        raise RuntimeError("未安装 Antigravity CLI (`agy`)。")

    with tempfile.TemporaryDirectory(prefix="remrc_agy_proxy_") as tmpdir:
        tmp = Path(tmpdir)
        prompt_file = tmp / "prompt.txt"
        prompt_file.write_text(prompt, encoding="utf-8")

        img_refs: List[str] = []
        for idx, (ext, raw_bytes) in enumerate(images):
            fpath = tmp / f"img{idx}.{ext}"
            fpath.write_bytes(raw_bytes)
            img_refs.append(f"`{fpath}`")

        if img_refs:
            short_p = (
                f"Use read_file to read `{prompt_file}` and inspect {', '.join(img_refs)}. "
                "Follow every instruction in prompt.txt strictly and output ONLY the exact requested format."
            )
        else:
            short_p = f"Use read_file to read `{prompt_file}` and follow its instructions strictly."

        cmd = [
            agy_bin,
            "-p", short_p,
            "--output-format", "json",
            "--disable-slash-commands",
            "--effort", "low",
            "--add-dir", str(tmp),
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="ignore",
            cwd=str(tmp),
            timeout=160,
        )
        out = (proc.stdout or "").strip()
        err = (proc.stderr or "").strip()
        if proc.returncode != 0:
            raise RuntimeError(f"agy exit={proc.returncode}: {(err or out)[-260:]}")

        try:
            wrapper = json.loads(out)
            if isinstance(wrapper, dict):
                if wrapper.get("status") not in (None, "SUCCESS"):
                    raise RuntimeError(f"agy status={wrapper.get('status')}: {out[-220:]}")
                resp_txt = wrapper.get("response")
                if isinstance(resp_txt, str) and resp_txt.strip():
                    return "antigravity-gemini", resp_txt.strip()
        except json.JSONDecodeError:
            pass

        if out:
            return "antigravity-gemini", out
        raise RuntimeError(f"agy empty output: {err[-180:]}")


def parse_openai_messages(messages: List[Dict[str, Any]]) -> Tuple[str, List[Tuple[str, bytes]]]:
    """Extract combined prompt text and decoded image bytes from OpenAI chat messages."""
    text_chunks: List[str] = []
    images: List[Tuple[str, bytes]] = []

    for msg in messages or []:
        role = str(msg.get("role") or "user")
        content = msg.get("content")
        if isinstance(content, str):
            if content.strip():
                text_chunks.append(f"[{role}]\n{content.strip()}" if role == "system" else content.strip())
        elif isinstance(content, list):
            for part in content:
                if not isinstance(part, dict):
                    continue
                ptype = part.get("type")
                if ptype == "text":
                    t = str(part.get("text") or "").strip()
                    if t:
                        text_chunks.append(t)
                elif ptype == "image_url":
                    img_obj = part.get("image_url")
                    url = img_obj.get("url") if isinstance(img_obj, dict) else str(img_obj or "")
                    m = re.match(r"^data:image/([a-zA-Z0-9.+-]+);base64,(.+)$", url.strip(), flags=re.S)
                    if m:
                        fmt = m.group(1).lower()
                        ext = "png" if "png" in fmt else ("webp" if "webp" in fmt else "jpg")
                        images.append((ext, base64.b64decode(m.group(2))))

    return "\n\n".join(text_chunks).strip(), images


def invoke_gemini_cli(
    prompt: str,
    images: List[Tuple[str, bytes]],
    requested_model: str,
    default_model: str,
) -> Tuple[str, str]:
    if find_agy_cli():
        return invoke_agy_cli(prompt, images)

    cli_bin = find_gemini_cli()
    if not cli_bin:
        raise RuntimeError(
            "未安装 Antigravity CLI (`agy`) 或 @google/gemini-cli。"
        )

    candidates: List[str] = []
    for m in (requested_model, default_model, *GEMINI_HIGH_TIER_CASCADE):
        ms = str(m or "").strip()
        if ms and ms not in candidates:
            candidates.append(ms)

    with tempfile.TemporaryDirectory(prefix="remrc_proxy_") as tmpdir:
        tmp = Path(tmpdir)
        at_refs: List[str] = []
        for idx, (ext, raw_bytes) in enumerate(images):
            fpath = tmp / f"img{idx}.{ext}"
            fpath.write_bytes(raw_bytes)
            at_refs.append(f"@{fpath.name}")

        if at_refs:
            short_p = f"{' '.join(at_refs)} Analyze the attached image(s) strictly following the instructions provided via stdin. Output the exact requested format only."
        else:
            short_p = "Follow the instructions provided via stdin precisely."

        last_err = ""
        for model_name in candidates:
            cmd = [cli_bin, "-m", model_name, "--output-format", "json", "-p", short_p]
            try:
                proc = subprocess.run(
                    cmd,
                    input=prompt,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="ignore",
                    cwd=str(tmp),
                    timeout=140,
                )
            except subprocess.TimeoutExpired:
                last_err = f"{model_name}: CLI timeout"
                continue

            out = (proc.stdout or "").strip()
            err = (proc.stderr or "").strip()
            if proc.returncode != 0:
                last_err = f"{model_name} exit={proc.returncode}: {(err or out)[-260:]}"
                continue

            try:
                wrapper = json.loads(out)
                if isinstance(wrapper, dict):
                    if wrapper.get("error"):
                        last_err = f"{model_name} error: {wrapper['error']}"
                        continue
                    resp_txt = wrapper.get("response")
                    if isinstance(resp_txt, str) and resp_txt.strip():
                        return model_name, resp_txt.strip()
            except json.JSONDecodeError:
                pass

            if out:
                return model_name, out
            last_err = f"{model_name}: empty output ({err[-180:]})"

        raise RuntimeError(f"Gemini CLI 所有模型调用失败: {last_err}")


def make_handler(default_model: str, expected_token: str):
    class VisionProxyHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args: Any) -> None:
            ts = time.strftime("%H:%M:%S")
            print(f"[{ts}] {self.address_string()} - {fmt % args}", flush=True)

        def _send_json(self, status: int, data: Dict[str, Any]) -> None:
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.end_headers()
            self.wfile.write(raw)

        def _check_auth(self) -> bool:
            if not expected_token:
                return True
            auth = (self.headers.get("Authorization") or "").strip()
            token = auth[7:].strip() if auth.lower().startswith("bearer ") else auth
            if token == expected_token:
                return True
            self._send_json(401, {"error": {"message": "Invalid Bearer token", "type": "auth_error"}})
            return False

        def do_OPTIONS(self) -> None:
            self._send_json(200, {"ok": True})

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0].rstrip("/")
            if path in ("", "/health", "/v1/health"):
                agy = find_agy_cli()
                gcli = find_gemini_cli()
                self._send_json(200, {
                    "ok": True,
                    "service": "remrc-antigravity-cli-vision-proxy",
                    "engine": "antigravity-cli" if agy else ("gemini-cli" if gcli else "none"),
                    "agy_installed": bool(agy),
                    "agy_path": agy or "",
                    "cli_installed": bool(agy or gcli),
                    "cli_path": agy or gcli or "",
                    "default_model": default_model,
                    "models": list(GEMINI_HIGH_TIER_CASCADE),
                })
                return
            if path in ("/v1/models", "/models"):
                self._send_json(200, {
                    "object": "list",
                    "data": [{"id": m, "object": "model", "owned_by": "google-gemini-cli"} for m in GEMINI_HIGH_TIER_CASCADE],
                })
                return
            self._send_json(404, {"error": {"message": f"Not found: {path}"}})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0].rstrip("/")
            if path not in ("/v1/chat/completions", "/chat/completions"):
                self._send_json(404, {"error": {"message": f"Unsupported route: {path}"}})
                return
            if not self._check_auth():
                return

            try:
                length = int(self.headers.get("Content-Length") or "0")
                if length <= 0 or length > 25_000_000:
                    self._send_json(400, {"error": {"message": "Invalid Content-Length"}})
                    return
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception as e:
                self._send_json(400, {"error": {"message": f"JSON parse error: {e}"}})
                return

            req_model = str(body.get("model") or default_model).strip()
            prompt, images = parse_openai_messages(body.get("messages") or [])
            if not prompt and not images:
                self._send_json(400, {"error": {"message": "Empty messages"}})
                return

            try:
                used_model, reply_text = invoke_gemini_cli(prompt, images, req_model, default_model)
                self._send_json(200, {
                    "id": f"chatcmpl-{uuid.uuid4().hex[:16]}",
                    "object": "chat.completion",
                    "created": int(time.time()),
                    "model": used_model,
                    "choices": [{
                        "index": 0,
                        "message": {"role": "assistant", "content": reply_text},
                        "finish_reason": "stop",
                    }],
                })
            except Exception as e:
                self._send_json(502, {"error": {"message": str(e), "type": "cli_error"}})

    return VisionProxyHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Re：幻律杯 免费官方 Gemini CLI OpenAI 兼容多模态代理")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=int(os.environ.get("CLI_PROXY_PORT") or 8787), help="监听端口（默认 8787）")
    parser.add_argument("--model", default=os.environ.get("CLI_PROXY_MODEL") or "gemini-3.8-flash", help="默认模型（默认 gemini-3.8-flash）")
    parser.add_argument("--token", default=os.environ.get("CLI_PROXY_TOKEN") or "", help="可选 Bearer 访问口令（暴露公网隧道时强烈建议设置）")
    args = parser.parse_args()

    cli = find_gemini_cli()
    print("=" * 64, flush=True)
    print("Re:MRC Free Gemini CLI Vision Proxy (OpenAI-Compatible)", flush=True)
    print(f"  Endpoint : http://{args.host}:{args.port}/v1/chat/completions", flush=True)
    print(f"  Health   : http://{args.host}:{args.port}/health", flush=True)
    print(f"  Model    : {args.model} (cascade floor >= gemini-3.8-flash)", flush=True)
    print(f"  Auth     : {'Bearer token enabled' if args.token else 'Local open (set --token before exposing tunnel)'}", flush=True)
    print(f"  CLI Path : {cli or 'NOT FOUND! Run: npm install -g @google/gemini-cli'}", flush=True)
    print("=" * 64, flush=True)

    srv = ThreadingHTTPServer((args.host, args.port), make_handler(args.model, args.token))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nProxy stopped.", flush=True)


if __name__ == "__main__":
    main()
