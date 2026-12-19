"""
Re：幻律杯 (MIRAGE RHYTHM CUP) — 本地手元录像 AI 批阅脚本（九宫格抽帧 + 自动打分 + 网站回写）
============================================================================================
三级省钱架构：
  1. 自动从 Supabase（或本地 tournament.json）拉取 handcam_status = 'pending' 的成绩提交；
     同一场课题模式 3 首歌共享 1 条手元链接，自动合并只下载、只批阅 1 次（成本再砍 3 倍！）。
  2. 使用 yt-dlp 自动拉取 B 站公开视频（限制 <=720p 省流），或读取本地 grader/videos/ 目录中下载好的云盘视频。
  3. 使用 FFmpeg（零 Token 成本）或 B 站官方 videoshot 抽取 9 张关键帧（#1 开场、#2-#7 游玩过程、#8-#9 结尾结算画面），
     拼接为 1 张 1800×1200 高清 3×3 九宫格审阅图（~200KB）。
  4. 调用免费多模态模型（Gemini 2.5 Flash / 智谱 glm-4v-flash / Qwen2.5-VL）对比：
     - 九宫格拼图 + 选手历史基准帧（防代打）+ 网页提交成绩（实拍手元与内录屏元均支持）
     输出风险分 (0–100) 与 verdict (pass / review / flag)。
  5. 自动把九宫格拼图与 AI 批阅报告回写到 Supabase，网页 1 秒实时点亮「✓ AI 核验通过 / ⚠ 建议复核 / ✕ 标红预警」！

用法：
  python handcam_grader.py                 # 批阅当前所有待核验手元（跑一次退出）
  python handcam_grader.py --watch         # 后台常驻，每 30 秒自动批阅新提交
  python handcam_grader.py --video a.mp4 --token ReMRC-R1 --song Igallta --score 988420
                                           # 单视频本地快速测试（无需配置 Supabase）
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GRADER_DIR = Path(__file__).resolve().parent
CONFIG_PATH = GRADER_DIR / "config.json"


def log(msg: str) -> None:
    ts = datetime.now().strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


# ---------------------------------------------------------------------------
# FFmpeg Discovery (supports both system PATH and pip-installed imageio-ffmpeg)
# ---------------------------------------------------------------------------
def resolve_ffmpeg() -> str:
    sys_bin = shutil.which("ffmpeg")
    if sys_bin:
        return sys_bin
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        raise RuntimeError(
            "未检测到 ffmpeg！请运行 `pip install -r grader/requirements.txt`（内置 imageio-ffmpeg，免配环境变量）或安装系统 ffmpeg。"
        )


def probe_video_info(ffmpeg_bin: str, video_path: Path) -> Dict[str, Any]:
    """Read duration and HDR/10-bit/Dolby-Vision color metadata from ffmpeg -i stderr (works without ffprobe)."""
    proc = subprocess.run(
        [ffmpeg_bin, "-i", str(video_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
    )
    err = proc.stderr or ""
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", err)
    if m:
        h, mn, sec = int(m.group(1)), int(m.group(2)), float(m.group(3))
        duration = max(5.0, h * 3600 + mn * 60 + sec)
    else:
        duration = 120.0

    low = err.lower()
    is_hlg = "arib-std-b67" in low
    is_pq = "smpte2084" in low
    is_dv = ("dovi" in low) or ("dolby vision" in low) or ("dvh1" in low) or ("dvhe" in low)
    is_bt2020 = "bt2020" in low
    is_10bit = ("10le" in low) or ("10be" in low) or ("p010" in low)
    is_hdr = is_hlg or is_pq or is_dv or (is_bt2020 and is_10bit)

    hdr_transfer = "hlg" if is_hlg else ("pq" if is_pq else ("bt2020" if is_hdr else None))
    if is_dv and is_hlg:
        hdr_label = "iOS HDR (Dolby Vision / HLG)"
    elif is_dv:
        hdr_label = "iOS HDR (Dolby Vision)"
    elif is_hlg:
        hdr_label = "iOS HDR (HLG)"
    elif is_pq:
        hdr_label = "HDR10 (PQ)"
    elif is_hdr:
        hdr_label = "HDR (BT.2020 10-bit)"
    else:
        hdr_label = ""

    return {
        "duration": duration,
        "is_hdr": is_hdr,
        "is_10bit": is_10bit,
        "hdr_transfer": hdr_transfer,
        "hdr_label": hdr_label,
    }


def probe_video_duration(ffmpeg_bin: str, video_path: Path) -> float:
    """Read video duration in seconds by parsing ffmpeg -i stderr (works without ffprobe)."""
    return float(probe_video_info(ffmpeg_bin, video_path)["duration"])


def fmt_ts(sec: float) -> str:
    s = int(round(sec))
    return f"{s // 60:02d}:{s % 60:02d}"


def _frame_stats_from_gray(buf: bytes, w: int = 80, h: int = 42) -> Tuple[float, float, float, float]:
    n = max(1, len(buf))
    total = 0
    total_sq = 0
    for v in buf:
        total += v
        total_sq += v * v
    mean_luma = total / n
    luma_std = math.sqrt(max(0.0, total_sq / n - mean_luma * mean_luma))

    edge_sum = 0.0
    edge_cnt = 0
    sharp_cnt = 0
    for y in range(1, h):
        row = y * w
        prev_row = (y - 1) * w
        for x in range(1, w):
            cur = buf[row + x]
            g = (abs(cur - buf[row + x - 1]) + abs(cur - buf[prev_row + x])) * 0.5
            edge_sum += g
            edge_cnt += 1
            if g >= 26.0:
                sharp_cnt += 1
    edge_energy = edge_sum / max(1, edge_cnt)
    sharp_edge_frac = sharp_cnt / max(1, edge_cnt)
    return mean_luma, luma_std, edge_energy, sharp_edge_frac


def _diff_gray(a: bytes, mean_a: float, b: bytes, mean_b: float) -> Tuple[float, float, float, float]:
    n = min(len(a), len(b))
    if n <= 0:
        return 99.0, 0.0, 1.0, 99.0
    diff_sum = 0
    quiet_cnt = 0
    active_cnt = 0
    for x, y in zip(a, b):
        df = abs(x - y)
        diff_sum += df
        if df <= 12:
            quiet_cnt += 1
        if df >= 16:
            active_cnt += 1
    return diff_sum / n, quiet_cnt / n, active_cnt / n, abs(mean_a - mean_b)


def score_settlement_tail(
    samples: List[Dict[str, Any]],
    play_end: float,
    duration: float,
    is_hdr: bool = False,
) -> Dict[str, Any]:
    """
    Multi-signal Phigros settlement screen detector over chronological tail samples.
    Mirrors js/video-9grid.js scoreSettlementTail() 1:1:
      - Handcam-friendly stability (`quiet_frac` >= 0.65 or `mean_diff` <= 6.5)
      - Chronological scene-plateau grouping (picks the FIRST sustained plateau after
        play_end and ignores post-settlement Control Center / home screen / app switches)
      - Selects the peak settled frame inside the plateau after Phigros score count-up finishes
    """
    d = max(4.0, float(duration or 60.0))
    if not samples:
        fb = round(max(0.3, min(d - 0.3, d - 1.0)), 2)
        return {
            "settlement_sec": fb,
            "fallbacks": [fb],
            "detected": False,
            "confidence": "low",
            "plateau_range": None,
        }

    n = len(samples)
    enriched: List[Dict[str, Any]] = []
    for s in samples:
        enriched.append({
            **s,
            "prev_diff": 99.0, "prev_quiet": 0.0, "prev_shift": 99.0,
            "next_diff": 99.0, "next_quiet": 0.0, "next_shift": 99.0,
        })

    for i in range(n - 1):
        md, qf, _af, gs = _diff_gray(
            enriched[i]["luma"], enriched[i]["mean_luma"],
            enriched[i + 1]["luma"], enriched[i + 1]["mean_luma"],
        )
        enriched[i]["next_diff"] = md
        enriched[i]["next_quiet"] = qf
        enriched[i]["next_shift"] = gs
        enriched[i + 1]["prev_diff"] = md
        enriched[i + 1]["prev_quiet"] = qf
        enriched[i + 1]["prev_shift"] = gs

    for i, f in enumerate(enriched):
        has_prev = i > 0
        has_next = i < n - 1
        f["local_quiet"] = max(f["prev_quiet"], f["next_quiet"]) if (has_prev and has_next) else (f["prev_quiet"] if has_prev else (f["next_quiet"] if has_next else 0.0))
        f["interior_quiet"] = min(f["prev_quiet"], f["next_quiet"]) if (has_prev and has_next) else f["local_quiet"]
        f["best_diff"] = min(f["prev_diff"], f["next_diff"]) if (has_prev and has_next) else (f["prev_diff"] if has_prev else (f["next_diff"] if has_next else 99.0))
        f["interior_diff"] = max(f["prev_diff"], f["next_diff"]) if (has_prev and has_next) else f["best_diff"]
        f["best_shift"] = min(f["prev_shift"], f["next_shift"]) if (has_prev and has_next) else (f["prev_shift"] if has_prev else (f["next_shift"] if has_next else 99.0))

        is_whiteout = f["mean_luma"] > (248.0 if is_hdr else 238.0) and f["edge_energy"] < (5.0 if is_hdr else 7.0) and f["luma_std"] < (10.0 if is_hdr else 14.0)
        is_blackout = f["mean_luma"] < (7.0 if is_hdr else 10.0) or f["luma_std"] < (7.0 if is_hdr else 10.0)
        f["is_visual_ok"] = (not is_blackout) and (not is_whiteout) and f["edge_energy"] >= (2.1 if is_hdr else 2.6)
        f["is_stable"] = (
            f["is_visual_ok"]
            and (f["local_quiet"] >= 0.65 or f["best_diff"] <= 6.5)
            and f["best_shift"] <= 15.0
        )

    plateaus: List[Dict[str, Any]] = []
    cur: Optional[Dict[str, Any]] = None
    for i, f in enumerate(enriched):
        if not f["is_stable"]:
            cur = None
            continue
        same_scene = (
            cur is not None
            and i == cur["last_idx"] + 1
            and f["prev_diff"] <= 22.0
            and f["prev_quiet"] >= 0.56
            and f["prev_shift"] <= 20.0
        )
        if same_scene:
            cur["frames"].append(f)
            cur["last_idx"] = i
        else:
            cur = {"frames": [f], "start_idx": i, "last_idx": i}
            plateaus.append(cur)

    def _score_in_plateau(f: Dict[str, Any], idx_in_p: int, total_in_p: int) -> float:
        pos = (idx_in_p / (total_in_p - 1)) if total_in_p > 1 else 0.5
        progress_bonus = 10.0 - abs(pos - 0.62) * 14.0
        if total_in_p >= 3 and idx_in_p == 0:
            progress_bonus -= 6.0
        if total_in_p >= 3 and idx_in_p == total_in_p - 1:
            progress_bonus -= 5.0
        stability = f["interior_quiet"] * 30.0 + f["local_quiet"] * 10.0 - min(f["interior_diff"], 35.0) * 1.1
        clarity = min(f["edge_energy"], 26.0) * 1.15 + min(f["sharp_edge_frac"], 0.35) * 48.0 + min(f["luma_std"], 75.0) * 0.16
        luma_pen = 0.0
        if f["mean_luma"] < 18.0:
            luma_pen += (18.0 - f["mean_luma"]) * 0.9
        if f["mean_luma"] > 218.0:
            luma_pen += (f["mean_luma"] - 218.0) * 0.7
        return stability + clarity + progress_bonus - luma_pen

    early_plateaus = [p for p in plateaus if p["frames"][0]["t"] <= play_end + 22.0]
    pool = early_plateaus if early_plateaus else plateaus
    sustained = [p for p in pool if len(p["frames"]) >= 2]

    chosen: Optional[Dict[str, Any]] = None
    confidence = "low"
    if sustained:
        rich = [
            p for p in sustained
            if (sum(f["edge_energy"] for f in p["frames"]) / len(p["frames"]) >= 3.2
                and sum(f["luma_std"] for f in p["frames"]) / len(p["frames"]) >= 13.5)
        ]
        chosen = rich[0] if rich else sustained[0]
        confidence = "high"
    elif pool:
        chosen = max(
            pool,
            key=lambda p: (
                p["frames"][0]["local_quiet"] * 30.0
                + min(p["frames"][0]["edge_energy"], 24.0) * 1.1
                + p["frames"][0]["sharp_edge_frac"] * 40.0
                - max(0.0, p["frames"][0]["t"] - (play_end + 8.0)) * 0.5
            ),
        )
        confidence = "medium"

    if chosen:
        scored = sorted(
            ((f, _score_in_plateau(f, idx, len(chosen["frames"]))) for idx, f in enumerate(chosen["frames"])),
            key=lambda x: x[1],
            reverse=True,
        )
        best = scored[0][0]
        return {
            "settlement_sec": round(float(best["t"]), 2),
            "fallbacks": [round(float(x[0]["t"]), 2) for x in scored[:4]],
            "detected": True,
            "confidence": confidence,
            "plateau_range": [round(float(chosen["frames"][0]["t"]), 2), round(float(chosen["frames"][-1]["t"]), 2)],
        }

    visual_pool = [f for f in enriched if f["is_visual_ok"]]
    candidates = visual_pool if visual_pool else enriched
    ranked = sorted(
        candidates,
        key=lambda f: (
            f["local_quiet"] * 22.0
            - min(f["best_diff"], 40.0) * 0.7
            + min(f["edge_energy"], 24.0) * 1.2
            + min(f["sharp_edge_frac"], 0.35) * 45.0
            + min(f["luma_std"], 70.0) * 0.15
            + (6.0 if f["t"] >= play_end + 1.5 else 0.0)
        ),
        reverse=True,
    )
    best = ranked[0]
    return {
        "settlement_sec": round(float(best["t"]), 2),
        "fallbacks": [round(float(f["t"]), 2) for f in ranked[:4]],
        "detected": False,
        "confidence": "low",
        "plateau_range": None,
    }


def _build_settlement_scan_times(play_end: float, play_start: float, duration: float) -> List[float]:
    scan_start = max(play_start + 2.0, play_end + 0.6)
    scan_end = min(duration - 0.15, play_end + 36.0)
    if scan_end - scan_start < 1.2:
        scan_start = max(0.4, min(duration - 1.5, duration - min(8.0, duration * 0.42)))
        scan_end = max(scan_start + 0.5, duration - 0.15)

    raw: List[float] = []
    golden_end = min(scan_end, scan_start + 12.5)
    golden_span = max(0.4, golden_end - scan_start)
    golden_count = max(4, min(11, round(golden_span / 1.15) + 1))
    for i in range(golden_count):
        raw.append(scan_start + golden_span * (i / max(1, golden_count - 1)))

    if scan_end > golden_end + 1.5:
        ext_span = scan_end - golden_end
        ext_count = max(2, min(5, round(ext_span / 4.0)))
        for i in range(1, ext_count + 1):
            raw.append(golden_end + ext_span * (i / ext_count))

    if scan_start <= duration - 1.2 <= scan_end:
        raw.append(duration - 1.2)
    if scan_start <= duration - 0.35 <= scan_end:
        raw.append(duration - 0.35)

    raw.sort()
    deduped: List[float] = []
    for t in raw:
        if not deduped or t - deduped[-1] >= 0.45:
            deduped.append(round(t, 2))
    return deduped


def compute_9grid_timestamps(
    duration: float,
    gameplay_window: Optional[Dict[str, Any]] = None,
) -> List[Tuple[str, float]]:
    """
    Cryptographic stratified random 8-frame gameplay sampling (#1..#8)
    + 1 automatically detected & FIXED Phigros settlement screen frame (#9).
    """
    rng = secrets.SystemRandom()
    d = max(4.0, float(duration))

    def _rand(lo: float, hi: float) -> float:
        a, b = min(lo, hi), max(lo, hi)
        return round(rng.uniform(a, b), 2)

    if gameplay_window and gameplay_window.get("play_start") is not None and gameplay_window.get("play_end") is not None:
        raw_settle = gameplay_window.get("settlement_sec")
        s_ts = max(0.4, min(d - 0.15, float(raw_settle))) if raw_settle is not None else max(0.4, d - 0.8)
        win_start = max(0.3, min(s_ts - 2.5, float(gameplay_window["play_start"])))
        max_play_end = max(win_start + 1.6, s_ts - 0.8)
        win_end = max(win_start + 1.6, min(max_play_end, float(gameplay_window["play_end"])))

        span = max(1.2, win_end - win_start)
        band_w = span / 8.0
        points: List[Tuple[str, float]] = []
        for i in range(8):
            lo = win_start + i * band_w + band_w * 0.08
            hi = win_start + (i + 1) * band_w - band_w * 0.08
            points.append((f"#{i + 1} 打歌随机", round(max(0.25, min(d - 0.25, _rand(lo, hi))), 2)))

        # #9 is strictly FIXED on the verified settlement timestamp (zero random jitter!)
        points.append(("#9 固定结算画面", round(max(0.3, min(d - 0.15, s_ts)), 2)))
        return points

    play_start = min(1.5, d * 0.02)
    play_end = max(play_start + 2.0, d * 0.90)
    band_w = (play_end - play_start) / 8.0
    points = []
    for i in range(8):
        lo = play_start + i * band_w + band_w * 0.08
        hi = play_start + (i + 1) * band_w - band_w * 0.08
        points.append((f"#{i + 1} 打歌随机", round(max(0.25, min(d - 0.25, _rand(lo, hi))), 2)))
    t9 = round(max(play_end + 0.3, d - min(2.0, d * 0.05)), 2)
    points.append(("#9 固定结算画面", max(0.3, min(d - 0.15, t9))))
    return points


def detect_gameplay_window_ffmpeg(ffmpeg_bin: str, video_path: Path, duration: float, is_hdr: bool = False) -> Optional[Dict[str, Any]]:
    """
    Zero-compute local gameplay window & settlement screen detector via FFmpeg raw 96x54 gray pipe (0 AI tokens).
    - Scans leading/trailing edges to exclude pre/post extra operations.
    - Runs a dedicated dense sequential tail scan after play_end to lock #9 onto the clearest Phigros settlement screen.
    """
    if duration < 4.0:
        return None
    mw, mh = 96, 54
    cx0, cx1, cy0, cy1 = 8, 88, 6, 48
    cw, ch = cx1 - cx0, cy1 - cy0
    frame_bytes = mw * mh

    def grab_crop(t: float) -> Optional[bytes]:
        ts = max(0.08, min(duration - 0.12, t))
        cmd = [
            ffmpeg_bin, "-v", "error",
            "-ss", f"{ts:.2f}",
            "-i", str(video_path),
            "-frames:v", "1",
            "-vf", f"scale={mw}:{mh},format=gray",
            "-f", "rawvideo", "-",
        ]
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False)
        if len(p.stdout) < frame_bytes:
            return None
        raw = p.stdout[:frame_bytes]
        out = bytearray(cw * ch)
        idx = 0
        for y in range(cy0, cy1):
            start = y * mw + cx0
            out[idx:idx + cw] = raw[start:start + cw]
            idx += cw
        return bytes(out)

    def sample_single(t: float) -> Optional[Dict[str, Any]]:
        ts = max(0.08, min(duration - 0.12, t))
        g = grab_crop(ts)
        if not g:
            return None
        ml, std, ee, sef = _frame_stats_from_gray(g, cw, ch)
        return {"t": ts, "luma": g, "mean_luma": ml, "luma_std": std, "edge_energy": ee, "sharp_edge_frac": sef}

    def probe_pair(t: float) -> Optional[Dict[str, float]]:
        t0 = max(0.12, min(duration - 0.60, t))
        f0 = sample_single(t0)
        f1 = sample_single(min(duration - 0.12, t0 + 0.45))
        if not f0 or not f1:
            return None
        md, qf, af, gs = _diff_gray(f0["luma"], f0["mean_luma"], f1["luma"], f1["mean_luma"])
        return {
            "t": t0,
            "mean_luma": f0["mean_luma"],
            "luma_std": f0["luma_std"],
            "edge_energy": f0["edge_energy"],
            "sharp_edge_frac": f0["sharp_edge_frac"],
            "motion": md,
            "quiet_frac": qf,
            "active_frac": af,
            "global_shift": gs,
        }

    try:
        if duration < 18.0:
            ps = max(0.35, duration * 0.04)
            rough_end = max(ps + 2.0, duration * 0.68)
            tail_samples = [s for s in (sample_single(t) for t in _build_settlement_scan_times(rough_end, ps, duration)) if s]
            settle = score_settlement_tail(tail_samples, rough_end, duration, is_hdr=is_hdr)
            pe = max(ps + 1.6, min(rough_end, settle["settlement_sec"] - 0.8))
            log(f"短视频打歌/结算锁定: 打歌 {fmt_ts(ps)} ~ {fmt_ts(pe)} | 固定 #9 结算 {fmt_ts(settle['settlement_sec'])} (confidence={settle['confidence']})")
            return {
                "play_start": round(ps, 2),
                "play_end": round(pe, 2),
                "settlement_sec": settle["settlement_sec"],
                "settlement_fallbacks": settle["fallbacks"],
                "settlement_detected": settle["detected"],
                "settlement_confidence": settle["confidence"],
            }

        mids = [p for p in (probe_pair(duration * 0.35), probe_pair(duration * 0.65)) if p]
        if not mids:
            return None
        ref_motion = max([m["motion"] for m in mids] + [5.0])
        motion_floor = max(2.8, min(8.0, ref_motion * 0.26))

        def is_game(p: Dict[str, float]) -> bool:
            return (
                p["mean_luma"] >= (7.0 if is_hdr else 9.0)
                and p["edge_energy"] >= (1.7 if is_hdr else 2.0)
                and not (p["mean_luma"] > (245.0 if is_hdr else 232.0) and p["edge_energy"] < 7.0)
                and p["motion"] >= motion_floor
                and p["active_frac"] >= 0.022
                and p["motion"] <= 76.0
                and p["global_shift"] <= 48.0
            )

        start_max = min(60.0, duration * 0.28)
        start_probes = [p for p in (probe_pair(0.5 + (start_max - 0.5) * i / 6.0) for i in range(7)) if p]
        first_idx = -1
        for i, p in enumerate(start_probes):
            if is_game(p):
                if i == len(start_probes) - 1 or is_game(start_probes[i + 1]) or (start_probes[i + 1]["mean_luma"] >= 9.0 and start_probes[i + 1]["motion"] >= motion_floor * 0.65):
                    first_idx = i
                    break
        if first_idx == 0:
            play_start = max(0.6, start_probes[0]["t"])
        elif first_idx > 0:
            mp = probe_pair((start_probes[first_idx - 1]["t"] + start_probes[first_idx]["t"]) / 2.0)
            play_start = (mp["t"] if (mp and is_game(mp)) else start_probes[first_idx]["t"]) + 0.8
        else:
            play_start = min(start_max, duration * 0.18)

        end_min = max(play_start + 8.0, duration - min(75.0, duration * 0.35))
        end_max = max(end_min + 1.0, duration - 0.65)
        end_probes = [p for p in (probe_pair(end_min + (end_max - end_min) * i / 9.0) for i in range(10)) if p]

        def _find_last_game(probes: List[Dict[str, float]]) -> int:
            for i in range(len(probes) - 1, 0, -1):
                if is_game(probes[i]) and is_game(probes[i - 1]):
                    return i
            for i in range(len(probes) - 1, -1, -1):
                if is_game(probes[i]):
                    return i
            return -1

        last_idx = _find_last_game(end_probes)
        if last_idx == -1 and end_min > play_start + 14.0:
            deep_min = max(play_start + 6.0, duration * 0.25)
            deep_probes = [p for p in (probe_pair(deep_min + (end_min - deep_min) * i / 5.0) for i in range(6)) if p]
            end_probes = deep_probes + end_probes
            last_idx = _find_last_game(end_probes)

        if last_idx != -1:
            lo_t = end_probes[last_idx]["t"]
            hi_t = end_probes[last_idx + 1]["t"] if last_idx < len(end_probes) - 1 else (duration - 0.35)
            for _ in range(2):
                if hi_t - lo_t <= 1.6:
                    break
                mid_t = (lo_t + hi_t) / 2.0
                mp = probe_pair(mid_t)
                if mp and is_game(mp):
                    lo_t = mid_t
                else:
                    hi_t = mid_t
            play_end = lo_t
        else:
            play_end = max(play_start + 6.0, end_min)

        if duration - play_end < 2.2:
            tail_tip = probe_pair(max(play_start + 3.0, duration - 1.1))
            if tail_tip and (tail_tip["motion"] < motion_floor * 0.78 or tail_tip["quiet_frac"] >= 0.72):
                play_end = max(play_start + 5.0, duration - 3.2)

        tail_samples = [s for s in (sample_single(t) for t in _build_settlement_scan_times(play_end, play_start, duration)) if s]
        settle = score_settlement_tail(tail_samples, play_end, duration, is_hdr=is_hdr)

        play_start = max(0.5, min(duration - 6.0, play_start))
        play_end = max(play_start + 4.0, min(settle["settlement_sec"] - 0.8, play_end))
        log(
            f"零算力打歌/结算锁定: 打歌 {fmt_ts(play_start)} ~ {fmt_ts(play_end)} | "
            f"固定 #9 结算 {fmt_ts(settle['settlement_sec'])} (detected={settle['detected']}, conf={settle['confidence']}, 总长 {fmt_ts(duration)})"
        )
        return {
            "play_start": round(play_start, 2),
            "play_end": round(play_end, 2),
            "settlement_sec": settle["settlement_sec"],
            "settlement_fallbacks": settle["fallbacks"],
            "settlement_detected": settle["detected"],
            "settlement_confidence": settle["confidence"],
        }
    except Exception:
        return None


def build_9grid_contact_sheet(video_path: Path, out_sheet_path: Path, baseline_save_path: Optional[Path] = None) -> Dict[str, Any]:
    """
    Extract 9 keyframes via FFmpeg and stitch into a crisp 2400x1350 (3x3) JPEG contact sheet.
    Automatically detects iOS HDR (HLG / PQ / Dolby Vision 10-bit BT.2020) and applies
    HDR->SDR tone-mapping so scores and gameplay never wash out or fail 10-bit mjpeg encoding.
    """
    ffmpeg_bin = resolve_ffmpeg()
    vinfo = probe_video_info(ffmpeg_bin, video_path)
    duration = float(vinfo["duration"])
    is_hdr = bool(vinfo["is_hdr"])
    if is_hdr:
        log(f"检测到 HDR 视频 [{vinfo['hdr_label']}]，自动启用 HDR→SDR 色调映射抽帧")
    gw = detect_gameplay_window_ffmpeg(ffmpeg_bin, video_path, duration, is_hdr=is_hdr)
    points = compute_9grid_timestamps(duration, gw)
    out_sheet_path.parent.mkdir(parents=True, exist_ok=True)

    sdr_scale_pad = "scale=800:450:force_original_aspect_ratio=decrease,pad=800:450:(ow-iw)/2:(oh-ih)/2:color=0x04060a,format=yuvj420p"
    hdr_vf_primary = (
        "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
        "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=pc,"
        "scale=800:450:force_original_aspect_ratio=decrease,"
        "pad=800:450:(ow-iw)/2:(oh-ih)/2:color=0x04060a,format=yuvj420p"
    )
    hdr_vf_fallback = (
        "scale=800:450:force_original_aspect_ratio=decrease,"
        "pad=800:450:(ow-iw)/2:(oh-ih)/2:color=0x04060a,"
        "eq=gamma=0.84:contrast=1.14:saturation=1.18,format=yuvj420p"
    )

    with tempfile.TemporaryDirectory(prefix="remrc_frames_") as tmpdir:
        tmp = Path(tmpdir)
        frame_files: List[Tuple[str, float, Path]] = []

        for idx, (label, ts) in enumerate(points, start=1):
            fp = tmp / f"f{idx:02d}.jpg"
            try_times = [ts]
            if idx == 9 and gw and gw.get("settlement_fallbacks"):
                for alt in gw["settlement_fallbacks"]:
                    if abs(float(alt) - ts) > 0.35:
                        try_times.append(float(alt))
            used_ts = ts
            vf_candidates = [hdr_vf_primary, hdr_vf_fallback, sdr_scale_pad] if is_hdr else [sdr_scale_pad]
            for cand_ts in try_times:
                extracted = False
                for vf_chain in vf_candidates:
                    if fp.exists():
                        fp.unlink(missing_ok=True)
                    cmd = [
                        ffmpeg_bin, "-y",
                        "-ss", f"{cand_ts:.2f}",
                        "-i", str(video_path),
                        "-frames:v", "1",
                        "-vf", vf_chain,
                        "-pix_fmt", "yuvj420p",
                        "-q:v", "3",
                        str(fp),
                    ]
                    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                    if fp.exists() and fp.stat().st_size > 1500:
                        used_ts = cand_ts
                        extracted = True
                        break
                if extracted:
                    break
            if fp.exists():
                frame_files.append((label, used_ts, fp))

        if not frame_files:
            raise RuntimeError(f"无法从视频抽帧: {video_path}")

        # Optionally save Frame #2 (active gameplay) as player's anti-proxy baseline if requested
        if baseline_save_path and len(frame_files) >= 2 and not baseline_save_path.exists():
            baseline_save_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(frame_files[1][2], baseline_save_path)

        # Stitch 3x3 HD grid (2400x1350) using Pillow (with timestamp badges), or fallback to pure FFmpeg tile filter
        settle_ok = bool(gw and gw.get("settlement_detected"))
        try:
            from PIL import Image, ImageDraw
            canvas = Image.new("RGB", (2400, 1350), (4, 6, 10))
            draw = ImageDraw.Draw(canvas)
            for idx, (label, ts, fp) in enumerate(frame_files[:9]):
                col, row = idx % 3, idx // 3
                x0, y0 = col * 800, row * 450
                tile = Image.open(fp).convert("RGB")
                canvas.paste(tile, (x0, y0))
                if idx == 8:
                    border_col = (52, 211, 153) if settle_ok else (251, 191, 36)
                    draw.rectangle([x0 + 1, y0 + 1, x0 + 798, y0 + 448], outline=border_col, width=4)
                    tag = f"#9 RESULT {fmt_ts(ts)}"
                    draw.rectangle([x0 + 10, y0 + 10, x0 + 186, y0 + 36], fill=(4, 6, 10))
                    draw.text((x0 + 18, y0 + 17), tag, fill=border_col)
                else:
                    draw.rectangle([x0, y0, x0 + 799, y0 + 449], outline=(56, 189, 248), width=2)
                    tag = f"#{idx + 1} {fmt_ts(ts)}"
                    draw.rectangle([x0 + 10, y0 + 10, x0 + 132, y0 + 34], fill=(4, 6, 10))
                    draw.text((x0 + 18, y0 + 16), tag, fill=(110, 231, 255))
            canvas.save(out_sheet_path, format="JPEG", quality=88, optimize=True)
        except ImportError:
            # Pure FFmpeg 3x3 tile fallback (zero Pillow dependency)
            pattern = str(tmp / "f%02d.jpg")
            cmd = [
                ffmpeg_bin, "-y",
                "-i", pattern,
                "-vf", "tile=3x3:margin=4:padding=4:color=0x04060a",
                "-q:v", "4",
                str(out_sheet_path),
            ]
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

    return {
        "duration_seconds": round(duration, 1),
        "frames": [{"label": lb, "timestamp": fmt_ts(ts)} for lb, ts, _ in frame_files],
        "sheet_bytes": out_sheet_path.stat().st_size,
    }


# ---------------------------------------------------------------------------
# Bilibili Zero-412 / Zero-Cookie Official HD Preview Sprite Slicer (videoshot)
# Works 24/7 on GitHub Actions cloud IPs with ZERO cookies & ZERO 412 blocks!
# ---------------------------------------------------------------------------
def build_9grid_from_bilibili_videoshot(bvid: str, out_sheet_path: Path, baseline_save_path: Optional[Path] = None) -> Optional[Dict[str, Any]]:
    if not bvid:
        return None
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": f"https://www.bilibili.com/video/{bvid}",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    api_url = f"https://api.bilibili.com/x/player/videoshot?bvid={bvid}&index=1"
    try:
        req = urllib.request.Request(api_url, headers=headers)
        with urllib.request.urlopen(req, timeout=15) as r:
            res = json.loads(r.read().decode("utf-8"))
        if res.get("code") != 0 or not res.get("data"):
            log(f"B站 videoshot 返回异常: {res.get('message')}")
            return None
        data = res["data"]
        images = data.get("image") or []
        indices = data.get("index") or []
        if not images or len(indices) < 3:
            log("B站 videoshot 尚未生成预览雪碧图（新投稿通常约 1 分钟后生成），将回退至 yt-dlp")
            return None

        nx = int(data.get("img_x_len") or 10)
        ny = int(data.get("img_y_len") or 10)
        tw = int(data.get("img_x_size") or 480)
        th = int(data.get("img_y_size") or 270)
        per_sprite = nx * ny
        total_frames = min(len(indices), len(images) * per_sprite)
        duration = float(indices[total_frames - 1]) if total_frames > 0 else 180.0

        from PIL import Image, ImageDraw
        sprite_cache: Dict[int, Any] = {}

        def get_sprite(sp_idx: int):
            if sp_idx not in sprite_cache:
                raw_u = images[sp_idx]
                full_u = ("https:" + raw_u) if raw_u.startswith("//") else raw_u
                s_req = urllib.request.Request(full_u, headers=headers)
                with urllib.request.urlopen(s_req, timeout=20) as sr:
                    sprite_cache[sp_idx] = Image.open(io.BytesIO(sr.read())).convert("RGB")
            return sprite_cache[sp_idx]

        # Zero-compute sprite edge scan to lock #1..#8 gameplay & fix #9 onto Phigros settlement screen
        gw_sprite: Optional[Dict[str, Any]] = None
        if total_frames >= 6 and duration >= 6.0:
            try:
                def sprite_sample(fi: int) -> Dict[str, Any]:
                    sp_i = fi // per_sprite
                    loc = fi % per_sprite
                    sx0, sy0 = (loc % nx) * tw, (loc // nx) * th
                    sp = get_sprite(sp_i)
                    c = sp.crop((sx0, sy0, min(sx0 + tw, sp.width), min(sy0 + th, sp.height))).resize((96, 54)).convert("L")
                    g = c.crop((8, 6, 88, 48)).tobytes()
                    ml, std, ee, sef = _frame_stats_from_gray(g, 80, 42)
                    return {
                        "fi": fi,
                        "t": float(indices[fi]),
                        "luma": g,
                        "mean_luma": ml,
                        "luma_std": std,
                        "edge_energy": ee,
                        "sharp_edge_frac": sef,
                    }

                edge_lim = max(4, int(total_frames * 0.35))
                samples_map: Dict[int, Dict[str, Any]] = {}
                scan_fis = sorted(set(
                    list(range(min(edge_lim + 2, total_frames)))
                    + list(range(max(0, total_frames - edge_lim - 2), total_frames))
                ))
                for fi in scan_fis:
                    samples_map[fi] = sprite_sample(fi)

                def frame_active(fi: int) -> bool:
                    s = samples_map[fi]
                    nxt = samples_map.get(fi + 1) or samples_map.get(fi - 1) or s
                    mot, _qf, af, gs = _diff_gray(s["luma"], s["mean_luma"], nxt["luma"], nxt["mean_luma"])
                    return (
                        s["mean_luma"] >= 9.0
                        and s["edge_energy"] >= 2.0
                        and not (s["mean_luma"] > 232.0 and s["edge_energy"] < 7.0)
                        and mot >= 4.0
                        and af >= 0.03
                        and gs <= 45.0
                    )

                ps = float(indices[0])
                for fi in range(min(edge_lim, total_frames - 2)):
                    if frame_active(fi) and frame_active(fi + 1):
                        ps = float(indices[fi])
                        break

                pe = float(indices[max(0, total_frames - 2)])
                last_fi = max(0, total_frames - 2)
                for fi in range(total_frames - 1, max(1, total_frames - edge_lim), -1):
                    if frame_active(fi) and frame_active(fi - 1):
                        pe = float(indices[fi])
                        last_fi = fi
                        break

                # Collect tail sprite frames after gameplay (always include at least the final 6 sprites for settlement scoring)
                tail_start_fi = min(last_fi + 1, max(0, total_frames - 6))
                tail_samples = []
                for fi in range(tail_start_fi, total_frames):
                    if fi not in samples_map:
                        samples_map[fi] = sprite_sample(fi)
                    if float(indices[fi]) - pe <= 36.0 or fi >= total_frames - 4:
                        tail_samples.append(samples_map[fi])

                settle = score_settlement_tail(tail_samples, pe, duration)
                if settle["settlement_sec"] > ps + 3.0:
                    gw_sprite = {
                        "play_start": round(ps, 2),
                        "play_end": round(max(ps + 2.0, min(pe, settle["settlement_sec"] - 0.8)), 2),
                        "settlement_sec": settle["settlement_sec"],
                        "settlement_detected": settle["detected"],
                        "settlement_confidence": settle["confidence"],
                    }
            except Exception:
                gw_sprite = None

        target_times = [ts for _, ts in compute_9grid_timestamps(max(10.0, duration), gw_sprite)]

        # Pick the closest frame index in indices[] for each of the 9 target timestamps
        picked_indices: List[Tuple[int, float]] = []
        for ts in target_times:
            best_i = min(range(total_frames), key=lambda i: abs(float(indices[i]) - ts))
            picked_indices.append((best_i, float(indices[best_i])))

        out_sheet_path.parent.mkdir(parents=True, exist_ok=True)
        canvas = Image.new("RGB", (1800, 1200), (4, 6, 10))
        draw = ImageDraw.Draw(canvas)
        frame_meta = []
        settle_ok = bool(gw_sprite and gw_sprite.get("settlement_detected"))

        for slot, (fi, real_ts) in enumerate(picked_indices):
            sp_idx = fi // per_sprite
            local_i = fi % per_sprite
            sx = (local_i % nx) * tw
            sy = (local_i // nx) * th
            sp_img = get_sprite(sp_idx)
            crop = sp_img.crop((sx, sy, min(sx + tw, sp_img.width), min(sy + th, sp_img.height)))
            # Fit cleanly into 600x400 tile keeping aspect ratio
            crop.thumbnail((600, 400))
            col, row = slot % 3, slot // 3
            x0, y0 = col * 600, row * 400
            ox = x0 + (600 - crop.width) // 2
            oy = y0 + (400 - crop.height) // 2
            canvas.paste(crop, (ox, oy))

            if baseline_save_path and slot == 1 and not baseline_save_path.exists():
                baseline_save_path.parent.mkdir(parents=True, exist_ok=True)
                crop.save(baseline_save_path, format="JPEG", quality=88)

            if slot == 8:
                border_col = (52, 211, 153) if settle_ok else (251, 191, 36)
                draw.rectangle([x0 + 1, y0 + 1, x0 + 598, y0 + 398], outline=border_col, width=3)
                tag = f"#9 RESULT {fmt_ts(real_ts)}"
                draw.rectangle([x0 + 8, y0 + 8, x0 + 174, y0 + 32], fill=(4, 6, 10))
                draw.text((x0 + 14, y0 + 14), tag, fill=border_col)
                frame_meta.append({"label": "#9 固定结算画面", "timestamp": fmt_ts(real_ts)})
            else:
                draw.rectangle([x0, y0, x0 + 599, y0 + 399], outline=(56, 189, 248), width=1)
                tag = f"#{slot + 1} {fmt_ts(real_ts)}"
                draw.rectangle([x0 + 8, y0 + 8, x0 + 124, y0 + 30], fill=(4, 6, 10))
                draw.text((x0 + 14, y0 + 13), tag, fill=(110, 231, 255))
                frame_meta.append({"label": f"#{slot + 1}", "timestamp": fmt_ts(real_ts)})

        canvas.save(out_sheet_path, format="JPEG", quality=88, optimize=True)
        log(f"已通过 B 站官方高清预览流 (videoshot) 免下载生成 3×3 九宫格！总帧数={total_frames}，时长≈{int(duration)}s")
        return {
            "duration_seconds": round(duration, 1),
            "frames": frame_meta,
            "sheet_bytes": out_sheet_path.stat().st_size,
            "source": "bilibili_videoshot_hd",
        }
    except Exception as e:
        log(f"B站 videoshot 提取失败，将回退 yt-dlp: {e}")
        return None


def resolve_b23_to_bvid(url: str) -> Optional[str]:
    """Resolve Bilibili mobile short link (https://b23.tv/xxxxxx) -> BVxxxxxxxxxx with zero cookies."""
    if not url or "b23.tv" not in url.lower():
        return None
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        },
    )
    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=15) as r:
            loc = r.headers.get("Location") or r.geturl() or ""
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location") or ""
    except Exception:
        return None
    m = re.search(r"\b(BV[0-9A-Za-z]{10})\b", loc)
    return m.group(1) if m else None


def resolve_public_gdrive_url(url: str) -> Optional[str]:
    """Convert public Google Drive share URL to direct download URL."""
    m = re.search(r"drive\.google\.com/(?:file/d/|open\?id=)([a-zA-Z0-9_-]{15,})", url or "")
    if not m:
        return None
    return f"https://drive.google.com/uc?export=download&id={m.group(1)}"


# ---------------------------------------------------------------------------
# Video Download Helper (Bilibili / YouTube / Public Google Drive / Direct URL via yt-dlp, or Local Cloud Folder)
# ---------------------------------------------------------------------------
def acquire_video_for_group(group: Dict[str, Any], cfg: Dict[str, Any], work_dir: Path) -> Optional[Path]:
    local_dir = (GRADER_DIR / (cfg.get("local_videos_dir") or "./videos")).resolve()
    local_dir.mkdir(parents=True, exist_ok=True)

    sub_ids = [s["id"] for s in group["submissions"]]
    p_code = group.get("account_code") or ""
    rnd = group["round"]
    provider = group.get("handcam_provider") or ""
    url = group.get("handcam_url") or ""

    # 1. Check if organizer already placed downloaded video in grader/videos/
    candidates = []
    for sid in sub_ids:
        for ext in (".mp4", ".mov", ".mkv", ".webm"):
            candidates.append(local_dir / f"{sid}{ext}")
    if p_code:
        for ext in (".mp4", ".mov", ".mkv", ".webm"):
            candidates.append(local_dir / f"{p_code}_R{rnd}{ext}")
            candidates.append(local_dir / f"{p_code.lower()}_r{rnd}{ext}")
    if group.get("handcam_bvid"):
        for ext in (".mp4", ".mov", ".mkv", ".webm"):
            candidates.append(local_dir / f"{group['handcam_bvid']}{ext}")

    for c in candidates:
        if c.exists() and c.stat().st_size > 10_000:
            log(f"命中本地已下载手元视频: {c.name}")
            return c

    # 2. Public video URLs (Bilibili / YouTube / Public Google Drive / Direct MP4) -> download <=720p via yt-dlp
    dl_url = resolve_public_gdrive_url(url) if provider == "gdrive" else url
    if provider in ("bilibili", "youtube", "gdrive", "direct") and dl_url:
        out_tpl = str(work_dir / f"dl_{sub_ids[0]}.%(ext)s")
        cmd = [
            sys.executable, "-m", "yt_dlp",
            "--no-playlist",
            "--extractor-retries", "3",
            "--user-agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "-f", "best[height<=720][ext=mp4]/best[height<=720]/bestvideo[height<=720]+bestaudio/best",
            "--merge-output-format", "mp4",
            "-o", out_tpl,
        ]
        if provider == "bilibili":
            cmd.extend(["--add-header", "Referer:https://www.bilibili.com/"])
            cookies = (cfg.get("bilibili_cookies_file") or "").strip()
            if cookies and Path(cookies).exists():
                cmd.extend(["--cookies", cookies])
        cmd.append(dl_url)

        log(f"正在通过 yt-dlp 拉取手元视频 (<=720p): {url}")
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="ignore")
        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout or "").strip()[-400:]
            log(f"yt-dlp 下载失败: {err_tail}")
            group["_dl_error"] = err_tail
            return None
        for p in work_dir.glob(f"dl_{sub_ids[0]}.*"):
            if p.suffix.lower() in (".mp4", ".mkv", ".webm", ".mov"):
                return p
        return None

    # 3. Cloud drive link -> try yt-dlp for direct/supported hosts in cloud mode, else report gracefully
    if cfg.get("cloud_mode"):
        log(f"云端模式遇到网盘外链 [{p_code} R{rnd}] ({provider}): {url}，将标记为人工复核并保留提取码。")
        return None
    code_hint = f" (提取码: {group.get('handcam_code')})" if group.get("handcam_code") else ""
    log(f"等待本地网盘视频 [{p_code} R{rnd}]：请从 {url}{code_hint} 下载并保存为 {local_dir / f'{p_code}_R{rnd}.mp4'}，放好后脚本会自动识别批阅。")
    return None


# ---------------------------------------------------------------------------
# AI 9-Grid Contact Sheet Auditor (Gemini 2.5 Flash / GLM-4V-Flash / Qwen-VL)
# ---------------------------------------------------------------------------
HANDCAM_AUDIT_PROMPT = """你是 Phigros 音游比赛「Re：幻律杯」的手元/屏元录像 AI 核验裁判。
下面提供了一张按时间顺序抽取的 **3×3 九宫格录像审阅图**：
- **#1 ~ #8**：系统自动锁定打歌区间后，按时间顺序随机抽取的 8 帧游玩过程画面；
- **右下角 #9（标注 `#9 结算` 或 `#9 RESULT`）**：系统自动识别并固定抽取的结尾 Phigros 结算画面；
若附带第二张图，则是该选手此前已通过核验的历史录像基准帧（用于排查跨轮异常）。

【重要赛制说明】
- 本赛事同时接受「实拍手元（handcam）」与「设备内录屏元（screen_recording）」，无需任何防伪口令！
- 纯内录屏元完全合法，绝不要因为画面中没有拍到手指或物理设备边框而扣分、提高风险分或标记异常。

【本单提交信息】
{submission_context}

【核验标准（请逐项严谨判断）】
1. is_valid_gameplay: #1~#8 画面是否确为有效的 Phigros 真实游玩录像（实拍手元或设备内录屏元均可，只要非静态图片/无关视频/明显自动演示即填 true）？
2. recording_type: 拍摄类型，实拍手元填 "handcam"，设备内录录屏填 "screen_recording"。
3. env_consistent: #1 到 #9 全程画幅、界面风格、设备/拍摄环境与光照是否自然连贯一致？
4. matches_baseline_player: 若提供了第二张历史基准帧，手型/设备/界面习惯是否与同一选手一致？（未提供历史基准帧或无法判断填 null）
5. result_matches_submission: 重点核对右下角固定结算帧 **#9**（必要时参考 #8）中可见的结算画面（单曲分数/ACC/课题总分/曲名）是否与提交信息一致？
6. suspected_edit: 是否发现明显画面硬切、背景/色温突变、或课题模式中途拼接迹象？
7. risk_score (0–100): 综合风险分。若 #1~#8 为真实连贯游玩且 #9 结算画面分数与提交一致、无剪辑迹象，请果断给出 0–20（"pass"），避免不必要的人工复核；21–60 表示有轻微疑点或 #9 未拍清分数需主办方复核；61–100 表示分数明显不符或高度可疑需拦截。
8. verdict: 严格取 "pass"（0–20）、"review"（21–60）、"flag"（61–100）。

严格只输出纯 JSON（不要额外文字）：
{{
  "is_valid_gameplay": true,
  "recording_type": "handcam",
  "env_consistent": true,
  "matches_baseline_player": null,
  "result_matches_submission": true,
  "suspected_edit": false,
  "risk_score": 10,
  "verdict": "pass",
  "reason": "一句话中文结论（供网页直接展示）",
  "detailed_findings": "逐帧核验细节说明（如游玩连贯性、拍摄类型、结尾结算分核对）"
}}"""


def _extract_json(text: str) -> Dict[str, Any]:
    s = re.sub(r"^```(?:json)?\s*", "", text.strip(), flags=re.I)
    s = re.sub(r"\s*```$", "", s)
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        a, b = s.find("{"), s.rfind("}")
        if a != -1 and b > a:
            return json.loads(s[a:b + 1])
        raise


def grade_contact_sheet_with_ai(
    sheet_path: Path,
    baseline_path: Optional[Path],
    group: Dict[str, Any],
    meta: Dict[str, Any],
    vision_cfg: Dict[str, Any],
) -> Dict[str, Any]:
    api_key = (vision_cfg.get("api_key") or "").strip()
    if not api_key:
        raise RuntimeError("grader/config.json 中未填写 vision_api.api_key")

    base_url = (vision_cfg.get("base_url") or "https://generativelanguage.googleapis.com/v1beta/openai").rstrip("/")
    model = vision_cfg.get("model") or "gemini-4-hydrogen"

    sub_summary = {
        "round": group["round"],
        "mode": "课题模式(三曲连打)" if group["round"] <= 2 else "普通模式",
        "player": f"{group.get('account_code', '')} {group.get('player_name', '')}",
        "player_initial_rks": group.get("initial_rks"),
        "video_duration_seconds": meta.get("duration_seconds"),
        "charts_submitted": [
            {
                "song": s["song"],
                "difficulty": s["difficulty"],
                "constant": s["constant"],
                "score": s.get("score"),
                "acc_pct": round(float(s.get("acc", 0)) * 100, 2),
                "single_rks": s.get("single_rks") or s.get("singleRks"),
                "course_total_score": s.get("course_total_score") or s.get("courseTotalScore"),
            }
            for s in group["submissions"]
        ],
    }

    prompt = HANDCAM_AUDIT_PROMPT.format(
        submission_context=json.dumps(sub_summary, ensure_ascii=False, indent=2),
    )

    sheet_b64 = base64.b64encode(sheet_path.read_bytes()).decode("ascii")
    content_parts: List[Dict[str, Any]] = [
        {"type": "text", "text": prompt},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{sheet_b64}"}},
    ]
    if baseline_path and baseline_path.exists():
        base_b64 = base64.b64encode(baseline_path.read_bytes()).decode("ascii")
        content_parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{base_b64}"}})

    def _post_ai(target_model: str, with_structured: bool) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "model": target_model,
            "temperature": 0.1,
            "max_tokens": 8192,
            "messages": [{"role": "user", "content": content_parts}],
        }
        if with_structured:
            payload["response_format"] = {"type": "json_object"}
            if "gemini" in target_model.lower():
                payload["reasoning_effort"] = "low"
        req = urllib.request.Request(
            f"{base_url}/chat/completions",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
                "User-Agent": "reMRC-grader/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=90) as resp:
            return json.loads(resp.read().decode("utf-8"))

    # Automatic Gemini model fallback chain if primary model returns 404/400/429
    candidate_models = [model]
    if "googleapis.com" in base_url:
        for fb in ("gemini-3.8-flash", "gemini-2.5-flash", "gemini-2.5-flash-lite"):
            if fb not in candidate_models:
                candidate_models.append(fb)

    body = None
    last_err = None
    for m_name in candidate_models:
        try:
            log(f"尝试调用视觉模型: {m_name}")
            body = _post_ai(m_name, True)
            break
        except urllib.error.HTTPError as e:
            err_txt = e.read().decode("utf-8", "ignore")[:300]
            last_err = f"HTTP {e.code} ({m_name}): {err_txt}"
            log(f"模型 {m_name} 返回 {e.code}: {err_txt}")
            if e.code == 400:
                try:
                    body = _post_ai(m_name, False)
                    break
                except urllib.error.HTTPError as e2:
                    err_txt2 = e2.read().decode("utf-8", "ignore")[:300]
                    last_err = f"HTTP {e2.code} ({m_name} fallback): {err_txt2}"
                    log(f"模型 {m_name} 降级参数仍失败: {last_err}")
                    continue
            if e.code in (404, 429, 503):
                continue
            raise RuntimeError(last_err)
    if body is None:
        raise RuntimeError(f"所有视觉模型均调用失败: {last_err}")

    report = _extract_json(body["choices"][0]["message"]["content"])

    # Rule-based sanity guard: escalate abnormal skill spikes (+0.8 above initial RKS) for human spot-check
    init_rks = float(group.get("initial_rks") or 0)
    if init_rks > 0:
        max_single = max(float(s.get("single_rks") or s.get("singleRks") or 0) for s in group["submissions"])
        if max_single - init_rks >= 0.85:
            report["risk_score"] = max(int(report.get("risk_score") or 0), 35)
            if report.get("verdict") == "pass":
                report["verdict"] = "review"
            report["reason"] = f"{report.get('reason', '')}（⚡ 暴走成绩提醒：单曲 rks {max_single:.2f} 显著高于初始 rks {init_rks:.2f}，建议抽看 15 秒敲击音画同步）"

    # Rule-based duration sanity check
    dur = float(meta.get("duration_seconds") or 0)
    if group["round"] <= 2 and dur < 180:
        report["risk_score"] = max(int(report.get("risk_score") or 0), 55)
        if report.get("verdict") == "pass":
            report["verdict"] = "review"
        report["reason"] = f"{report.get('reason', '')}（⚠ 课题模式三曲录像仅 {int(dur)} 秒，时长异常偏短）"

    return report


# ---------------------------------------------------------------------------
# Backend Connectors (Cloudflare Plan A, Supabase Plan B, or Local JSON)
# ---------------------------------------------------------------------------
def _api_base(cfg: Dict[str, Any]) -> str:
    mode = (cfg.get("mode") or "supabase").lower()
    if mode == "cloudflare":
        return f"{cfg['cloudflare_api_url'].rstrip('/')}/api"
    fn_path = (cfg.get("supabase_function_path") or "swift-handler/api").strip("/")
    return f"{cfg['supabase_url'].rstrip('/')}/functions/v1/{fn_path}"


def _cloud_headers(cfg: Dict[str, Any], include_json: bool = False) -> Dict[str, str]:
    headers = {
        "X-Grader-Secret": (cfg.get("grader_secret") or "").strip(),
        "User-Agent": "reMRC-grader/1.0",
    }
    anon = (cfg.get("supabase_anon_key") or "").strip()
    if anon:
        headers["apikey"] = anon
    if include_json:
        headers["Content-Type"] = "application/json"
    return headers


def fetch_pending_from_cloud(cfg: Dict[str, Any]) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    # Fetch both 'pending' AND previously cloud-skipped 'ai_review' rows that still have NO 9-grid contact sheet!
    if (cfg.get("mode") or "supabase").lower() == "supabase":
        sb_url = cfg["supabase_url"].rstrip("/")
        anon = (cfg.get("supabase_anon_key") or "sb_publishable_77M7NS3M8bayh_-mXlXiEQ_mLuEWM6b").strip()
        h = {"apikey": anon, "Accept": "application/json", "User-Agent": "reMRC-grader/1.0"}
        try:
            cfg_req = urllib.request.Request(f"{sb_url}/rest/v1/tournament_config?id=eq.1", headers=h)
            t_cfg = (json.loads(urllib.request.urlopen(cfg_req, timeout=20).read().decode("utf-8")) or [{}])[0]
            sub_url = (
                f"{sb_url}/rest/v1/submissions"
                "?select=*,players:players_public(id,account_code,name,initial_rks)"
                "&contact_sheet_url=is.null"
                "&handcam_status=in.(pending,ai_review)"
                "&order=submitted_at.asc"
            )
            sub_req = urllib.request.Request(sub_url, headers=h)
            rows = json.loads(urllib.request.urlopen(sub_req, timeout=20).read().decode("utf-8"))
            # In cloud mode, also re-attempt 'ai_review' rows for public video hosts (Bilibili incl. b23.tv / YouTube / Google Drive / Direct)
            if cfg.get("cloud_mode"):
                rows = [
                    r for r in rows
                    if r.get("handcam_status") == "pending"
                    or (r.get("handcam_status") == "ai_review" and r.get("handcam_provider") in ("bilibili", "youtube", "gdrive", "direct"))
                ]
            return t_cfg, rows
        except Exception as e:
            log(f"扩展拉取失败，回退至 /grader/pending: {e}")

    url = f"{_api_base(cfg)}/grader/pending"
    req = urllib.request.Request(url, headers=_cloud_headers(cfg))
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data.get("config") or {}, data.get("pending") or []
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")[:300]
        if e.code == 403:
            print(f"::error::GRADER_SECRET 不匹配 (HTTP 403): 请确保 GitHub Secrets 与 Supabase Secrets 中的 GRADER_SECRET 完全一致！返回: {body}", flush=True)
        else:
            print(f"::error::拉取待审手元失败 ({url}) HTTP {e.code}: {body}", flush=True)
        raise


def push_report_to_cloud(cfg: Dict[str, Any], sub_ids: List[str], report: Dict[str, Any], sheet_path: Optional[Path]) -> None:
    url = f"{_api_base(cfg)}/grader/report"
    payload: Dict[str, Any] = {
        "submissionIds": sub_ids,
        "verdict": report.get("verdict", "review"),
        "riskScore": int(report.get("risk_score", 50)),
        "report": report,
    }
    if sheet_path and sheet_path.exists():
        payload["contactSheetBase64"] = base64.b64encode(sheet_path.read_bytes()).decode("ascii")
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=_cloud_headers(cfg, include_json=True),
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        log(f"已同步回写云端 ({len(sub_ids)} 条) -> 状态: {res.get('status')} | 九宫格图: {res.get('contactSheetUrl')}")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")[:300]
        print(f"::error::回写审核结果失败 ({url}) HTTP {e.code}: {body}", flush=True)
        raise


def process_pending_batch(cfg: Dict[str, Any]) -> int:
    mode = (cfg.get("mode") or "cloudflare").lower()
    sheets_dir = (GRADER_DIR / (cfg.get("contact_sheets_dir") or "./output_sheets")).resolve()
    baselines_dir = (GRADER_DIR / (cfg.get("baselines_dir") or "./baselines")).resolve()

    if mode in ("cloudflare", "supabase"):
        _t_cfg, pending_rows = fetch_pending_from_cloud(cfg)
    else:
        json_path = (GRADER_DIR / (cfg.get("local_tournament_json") or "../data/tournament.json")).resolve()
        tour = json.loads(json_path.read_text(encoding="utf-8"))
        p_lookup = {}
        for t in tour.get("teams") or []:
            for p in t.get("players") or []:
                p_lookup[p["id"]] = p
        pending_rows = []
        for s in tour.get("submissions") or []:
            if s.get("handcamStatus", "pending") == "pending":
                p = p_lookup.get(s["playerId"]) or {}
                pending_rows.append({
                    **s,
                    "player_id": s["playerId"],
                    "handcam_provider": s.get("handcamProvider"),
                    "handcam_bvid": s.get("handcamBvid"),
                    "handcam_url": s.get("handcamUrl"),
                    "handcam_code": s.get("handcamCode"),
                    "players": {"account_code": p.get("accountCode", ""), "name": p.get("name", ""), "initial_rks": p.get("initialRks", 0)},
                })

    if not pending_rows:
        return 0

    # Group by (player_id, round, handcam_url) so 3-song Challenge Mode videos are graded ONCE!
    grouped: Dict[Tuple[str, int, str], Dict[str, Any]] = {}
    for row in pending_rows:
        pid = row.get("player_id") or row.get("playerId")
        rnd = int(row["round"])
        hurl = row.get("handcam_url") or row.get("handcamUrl") or row["id"]
        key = (pid, rnd, hurl)
        if key not in grouped:
            pinfo = row.get("players") or {}
            grouped[key] = {
                "player_id": pid,
                "account_code": pinfo.get("account_code", ""),
                "player_name": pinfo.get("name", pid),
                "initial_rks": pinfo.get("initial_rks", 0),
                "round": rnd,
                "handcam_provider": row.get("handcam_provider"),
                "handcam_bvid": row.get("handcam_bvid"),
                "handcam_url": row.get("handcam_url"),
                "handcam_code": row.get("handcam_code"),
                "submissions": [],
            }
        grouped[key]["submissions"].append(row)

    graded_count = 0
    with tempfile.TemporaryDirectory(prefix="remrc_dl_") as dl_tmp:
        for group in grouped.values():
            sub_ids = [s["id"] for s in group["submissions"]]
            sheet_name = f"sheet_{group['account_code'] or group['player_id']}_R{group['round']}_{int(time.time())}.jpg"
            sheet_path = sheets_dir / sheet_name
            baseline_path = baselines_dir / f"{group['player_id']}.jpg"
            existing_baseline = baseline_path if baseline_path.exists() else None

            meta = None
            video_path = None

            # Auto-resolve b23.tv mobile short links -> BVxxxxxxxxxx before videoshot!
            bvid = group.get("handcam_bvid")
            if group.get("handcam_provider") == "bilibili" and not bvid and group.get("handcam_url"):
                resolved_bv = resolve_b23_to_bvid(group["handcam_url"])
                if resolved_bv:
                    log(f"已自动还原 B 站短链 {group['handcam_url']} -> {resolved_bv}")
                    bvid = resolved_bv
                    group["handcam_bvid"] = resolved_bv

            # Fast zero-412 / zero-cookie path for Bilibili: official HD videoshot sprite!
            if group.get("handcam_provider") == "bilibili" and bvid:
                log(f"优先使用 B 站官方高清预览雪碧图 (videoshot) 批阅 [{group['account_code']} R{group['round']} {bvid}] …")
                meta = build_9grid_from_bilibili_videoshot(bvid, sheet_path, baseline_save_path=None)

            # Fallback to local video / yt-dlp download if videoshot unavailable or non-Bilibili
            if meta is None:
                video_path = acquire_video_for_group(group, cfg, Path(dl_tmp))
                if not video_path:
                    if cfg.get("cloud_mode") and mode in ("cloudflare", "supabase"):
                        provider = group.get("handcam_provider") or "other"
                        dl_err = str(group.get("_dl_error") or "")
                        if provider == "bilibili":
                            reason = "云端暂未获取到该 B 站视频预览流（可能是新投稿转码中或错设成「仅自己可见」），将在下轮自动重试或由选手/主办方点下方按钮 3 秒补抽九宫格。"
                            risk = 40
                            verdict = "review"
                        else:
                            code_txt = f"（提取码：{group.get('handcam_code')}）" if group.get("handcam_code") else ""
                            reason = f"该网盘外链{code_txt}要求账号登录下载，云端无法免登抓取；请选手或主办方点击弹窗底部「⚡ 选本地视频 3 秒自动 AI 核验」即可 5 秒全绿通过（无需上传原视频）。"
                            risk = 25
                            verdict = "review"
                        fallback_report = {
                            "is_valid_gameplay": None,
                            "recording_type": None,
                            "env_consistent": None,
                            "matches_baseline_player": None,
                            "result_matches_submission": None,
                            "suspected_edit": None,
                            "risk_score": risk,
                            "verdict": verdict,
                            "reason": reason,
                            "detailed_findings": f"provider={provider}, url={group.get('handcam_url')} {dl_err[:200]}",
                        }
                        push_report_to_cloud(cfg, sub_ids, fallback_report, None)
                        graded_count += len(sub_ids)
                    continue

            log(f"正在准备 3×3 九宫格与多模态 AI 核验 [{group['account_code']} R{group['round']}] …")
            try:
                if meta is None and video_path is not None:
                    meta = build_9grid_contact_sheet(video_path, sheet_path, baseline_save_path=None)
                log(f"九宫格就绪: {sheet_path.name} ({meta['sheet_bytes'] // 1024} KB, 视频时长 {meta['duration_seconds']}s)")

                log("正在调用多模态 AI 进行手元/屏元打分与核验…")
                report = grade_contact_sheet_with_ai(
                    sheet_path, existing_baseline, group, meta, cfg.get("vision_api") or {}
                )
                log(f"AI 批阅结果: verdict={report.get('verdict')} risk={report.get('risk_score')} | {report.get('reason')}")
            except Exception as group_err:
                print(f"::error::批阅 [{group['account_code']} R{group['round']}] 失败: {group_err}", flush=True)
                continue

            # Save baseline frame on first PASS for future cross-round anti-proxy checks
            if report.get("verdict") == "pass" and not baseline_path.exists():
                if video_path is not None:
                    build_9grid_contact_sheet(video_path, sheet_path, baseline_save_path=baseline_path)
                elif group.get("handcam_bvid"):
                    build_9grid_from_bilibili_videoshot(group["handcam_bvid"], sheet_path, baseline_save_path=baseline_path)

            if mode in ("cloudflare", "supabase"):
                push_report_to_cloud(cfg, sub_ids, report, sheet_path)
            else:
                # Update local tournament.json directly & copy sheet into ../data/sheets/
                json_path = (GRADER_DIR / (cfg.get("local_tournament_json") or "../data/tournament.json")).resolve()
                public_sheets = json_path.parent / "sheets"
                public_sheets.mkdir(parents=True, exist_ok=True)
                shutil.copy2(sheet_path, public_sheets / sheet_name)
                tour = json.loads(json_path.read_text(encoding="utf-8"))
                vmap = {"pass": "ai_pass", "review": "ai_review", "flag": "ai_flag"}
                for s in tour.get("submissions") or []:
                    if s["id"] in sub_ids:
                        s["handcamStatus"] = vmap.get(report.get("verdict", "review"), "ai_review")
                        s["aiRiskScore"] = int(report.get("risk_score", 50))
                        s["aiVerdict"] = report.get("verdict", "review")
                        s["aiReport"] = report
                        s["contactSheetUrl"] = f"./data/sheets/{sheet_name}"
                        s["gradedAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                json_path.write_text(json.dumps(tour, ensure_ascii=False, indent=2), encoding="utf-8")
                log(f"已回写本地 {json_path.name} 与九宫格图片 ./data/sheets/{sheet_name}")

            graded_count += len(sub_ids)

    return graded_count


def load_config_from_env() -> Dict[str, Any]:
    return {
        "mode": (os.environ.get("GRADER_MODE") or "supabase").lower(),
        "cloud_mode": True,
        "supabase_url": (os.environ.get("SUPABASE_URL") or "").strip(),
        "supabase_function_path": (os.environ.get("SUPABASE_FUNCTION_PATH") or "swift-handler/api").strip(),
        "supabase_anon_key": (os.environ.get("SUPABASE_ANON_KEY") or "sb_publishable_77M7NS3M8bayh_-mXlXiEQ_mLuEWM6b").strip(),
        "cloudflare_api_url": (os.environ.get("CLOUDFLARE_API_URL") or "").strip(),
        "grader_secret": (os.environ.get("GRADER_SECRET") or "").strip(),
        "local_videos_dir": "./videos",
        "contact_sheets_dir": "./output_sheets",
        "baselines_dir": "./baselines",
        "vision_api": {
            "base_url": (os.environ.get("VISION_BASE_URL") or "https://generativelanguage.googleapis.com/v1beta/openai").strip(),
            "model": (os.environ.get("VISION_MODEL") or "gemini-4-hydrogen").strip(),
            "api_key": (os.environ.get("VISION_API_KEY") or "").strip(),
        },
        "bilibili_cookies_file": (os.environ.get("BILIBILI_COOKIES_FILE") or "").strip(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Re：幻律杯 手元九宫格 AI 自动批阅脚本（支持本地 & GitHub Actions 24小时云端）")
    parser.add_argument("--watch", action="store_true", help="后台常驻轮询新提交")
    parser.add_argument("--cloud", action="store_true", help="从环境变量读取密钥（GitHub Actions 24h 无人值守云端模式）")
    parser.add_argument("--video", type=str, help="单视频本地快速测试路径")
    parser.add_argument("--song", type=str, default="Igallta", help="单视频测试曲名")
    parser.add_argument("--score", type=int, default=988420, help="单视频测试分数")
    parser.add_argument("--sheet-only", action="store_true", help="仅生成九宫格图，不调 AI")
    args = parser.parse_args()

    if args.video:
        vp = Path(args.video).resolve()
        out_sheet = GRADER_DIR / "output_sheets" / f"test_{vp.stem}_9grid.jpg"
        meta = build_9grid_contact_sheet(vp, out_sheet)
        log(f"单视频九宫格已生成: {out_sheet} ({meta['sheet_bytes'] // 1024} KB, 时长 {meta['duration_seconds']}s)")
        if args.sheet_only:
            return
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8")) if CONFIG_PATH.exists() else load_config_from_env()
        if not (cfg.get("vision_api") or {}).get("api_key"):
            log("未找到 API Key，跳过 AI 打分（可使用 --sheet-only 仅抽九宫格）。")
            return
        acc = args.score / 1_000_000.0
        rks = round((((acc * 100.0 - 55.0) / 45.0) ** 2) * 16.1, 4) if acc >= 0.7 else 0.0
        group = {
            "round": 1, "account_code": "TEST", "player_name": "本地测试", "initial_rks": 16.0,
            "submissions": [{"id": "test-1", "song": args.song, "difficulty": "IN", "constant": 16.1, "score": args.score, "acc": acc, "single_rks": rks}],
        }
        report = grade_contact_sheet_with_ai(out_sheet, None, group, meta, cfg.get("vision_api") or {})
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return

    if args.cloud or (not CONFIG_PATH.exists() and os.environ.get("GRADER_SECRET")):
        cfg = load_config_from_env()
        if not cfg["grader_secret"] or not cfg["supabase_url"]:
            log("云端模式缺少环境变量 SUPABASE_URL 或 GRADER_SECRET，退出。")
            sys.exit(1)
    elif CONFIG_PATH.exists():
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    else:
        log(f"未找到配置文件 {CONFIG_PATH}。")
        log("请复制 grader/config.example.json 为 grader/config.json（或在网页管理台一键导出）后重启。")
        sys.exit(1)
    if args.watch:
        interval = int(cfg.get("poll_interval_seconds") or 30)
        log(f"启动手元 AI 批阅守护模式（每 {interval} 秒检查一次待核验手元，按 Ctrl+C 退出）…")
        while True:
            try:
                n = process_pending_batch(cfg)
                if n > 0:
                    log(f"本轮完成 {n} 条手元批阅并已同步至网站。")
            except KeyboardInterrupt:
                break
            except Exception as e:
                log(f"批阅轮询异常: {e}")
            time.sleep(interval)
    else:
        n = process_pending_batch(cfg)
        log(f"批阅任务结束，共处理 {n} 条记录。")


if __name__ == "__main__":
    main()
