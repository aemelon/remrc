"""
Re：幻律杯 (MIRAGE RHYTHM CUP) — 本地/云端手元录像多节点 AI 批阅脚本
========================================================================
核心能力：
  1. 自动从 Supabase（或本地 tournament.json）拉取 handcam_status = 'pending' 的成绩提交；
     同一场录像 3 首歌共享 1 条录像记录，自动合并只下载、只批阅 1 次（成本砍 3 倍）。
  2. 支持 B 站官方高清 videoshot 免下载抽帧、yt-dlp 自动拉取公开视频（<=720p），以及本地视频直读；
     原生支持 iOS HDR（Dolby Vision 8.4 / HLG / HDR10 PQ 10-bit BT.2020）自动色调映射转 SDR。
  3. 动态多节点抽帧（>= 12 帧，最高 24 帧，4 列高清审阅图）：
     - 曲目启动页面 (START)：记录进入时间 loadingStartSec（曲师/谱师/画师/等级/曲绘/tips）
     - 曲中任意 (PLAY)：剔除暂停区间后的密码学分层随机帧
     - 暂停 (PAUSE，如有)：动态自动加截暂停帧，并检测疑似「曲中重开」
     - 结算画面 (RESULT)：记录首次弹出时间 settlementStartSec + 最清晰稳定帧
     R3 / R4 自动切分连续 3 曲，计算 `下一首启动时间 - 当前结算弹出时间 <= 90s`。
  4. 多通道视觉引擎（画质下限 >= gemini-3.8-flash）：
     - Vertex AI Express 原生 REST（免费试用/GDP 赠金直连）
     - Google AI Studio 原生 REST & OpenAI 兼容接口（支持多 Key 轮询 + 备用通道自动故障转移）
     - 官方免费 `gemini` CLI（@google/gemini-cli，个人 Google 账号 OAuth 免费 1,000 次/天，0 费用）

用法：
  python handcam_grader.py --vision-backend auto
  python handcam_grader.py --vision-backend cli --watch
  python handcam_grader.py --video a.mp4 --round 3 --song Igallta --score 988420 --vision-backend cli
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
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GRADER_DIR = Path(__file__).resolve().parent
CONFIG_PATH = GRADER_DIR / "config.json"

# Strictly >= gemini-3.8-flash quality floor cascade (highest Gemini tier first)
GEMINI_HIGH_TIER_CASCADE = (
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3-flash-preview",
    "gemini-2.5-pro",
)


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
    return float(probe_video_info(ffmpeg_bin, video_path)["duration"])


def fmt_ts(sec: float) -> str:
    s = max(0, int(round(float(sec or 0))))
    return f"{s // 60:02d}:{s % 60:02d}"


def _median_or(vals: List[float], fallback: float) -> float:
    clean = [float(x) for x in vals if x is not None and math.isfinite(float(x))]
    return float(statistics.median(clean)) if clean else float(fallback)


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


def _build_static_plateaus(samples: List[Dict[str, Any]], is_hdr: bool = False) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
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
        f["is_visual_ok"] = (not is_blackout) and (not is_whiteout) and f["edge_energy"] >= (2.0 if is_hdr else 2.5)
        f["is_stable"] = (
            f["is_visual_ok"]
            and (f["local_quiet"] >= 0.64 or f["best_diff"] <= 6.8)
            and f["best_shift"] <= 16.0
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

    return enriched, plateaus


def score_settlement_tail(
    samples: List[Dict[str, Any]],
    play_end: float,
    duration: float,
    is_hdr: bool = False,
) -> Dict[str, Any]:
    """
    Multi-signal Phigros settlement screen detector over chronological post-play samples.
    Returns both `settlement_start_sec` (first pop-up moment for 90s gap check) and
    `settlement_sec` (peak settled frame for crisp score readability).
    """
    d = max(4.0, float(duration or 60.0))
    if not samples:
        fb = round(max(0.3, min(d - 0.3, play_end + 2.0)), 2)
        return {
            "settlement_sec": fb,
            "settlement_start_sec": fb,
            "fallbacks": [fb],
            "detected": False,
            "confidence": "low",
            "plateau_range": None,
        }

    enriched, plateaus = _build_static_plateaus(samples, is_hdr=is_hdr)

    def _score_in_plateau(f: Dict[str, Any], idx_in_p: int, total_in_p: int) -> float:
        pos = (idx_in_p / (total_in_p - 1)) if total_in_p > 1 else 0.5
        progress_bonus = 10.0 - abs(pos - 0.60) * 14.0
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
            if (sum(f["edge_energy"] for f in p["frames"]) / len(p["frames"]) >= 3.0
                and sum(f["luma_std"] for f in p["frames"]) / len(p["frames"]) >= 13.0)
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
        p_start = round(float(chosen["frames"][0]["t"]), 2)
        p_end = round(float(chosen["frames"][-1]["t"]), 2)
        return {
            "settlement_sec": round(float(best["t"]), 2),
            "settlement_start_sec": p_start,
            "fallbacks": [round(float(x[0]["t"]), 2) for x in scored[:4]],
            "detected": True,
            "confidence": confidence,
            "plateau_range": [p_start, p_end],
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
    ts = round(float(best["t"]), 2)
    return {
        "settlement_sec": ts,
        "settlement_start_sec": ts,
        "fallbacks": [round(float(f["t"]), 2) for f in ranked[:4]],
        "detected": False,
        "confidence": "low",
        "plateau_range": None,
    }


def score_loading_intro(
    samples: List[Dict[str, Any]],
    play_start: float,
    is_hdr: bool = False,
) -> Dict[str, Any]:
    """
    Phigros Song Loading / Intro Screen Detector over chronological pre-play samples.
    Mirrors js/video-9grid.js scoreLoadingIntro(): picks the LAST sustained rich static plateau
    immediately preceding `play_start` (composer/charter/illustrator/Lv/jacket/tips screen).
    """
    ps = max(0.2, float(play_start or 2.0))
    if not samples:
        fb = round(max(0.15, ps - 2.0), 2)
        return {
            "loading_start_sec": fb,
            "loading_frame_sec": fb,
            "fallbacks": [fb],
            "detected": False,
            "confidence": "low",
            "plateau_range": None,
        }

    enriched, plateaus = _build_static_plateaus(samples, is_hdr=is_hdr)
    near = [p for p in plateaus if ps - 9.5 <= p["frames"][-1]["t"] <= ps + 1.5]
    pool = near if near else [p for p in plateaus if p["frames"][0]["t"] <= ps + 0.8]
    sustained = [p for p in pool if len(p["frames"]) >= 2]

    chosen: Optional[Dict[str, Any]] = None
    confidence = "low"
    if sustained:
        rich = [
            p for p in sustained
            if (sum(f["edge_energy"] for f in p["frames"]) / len(p["frames"]) >= 2.8
                and sum(f["luma_std"] for f in p["frames"]) / len(p["frames"]) >= 12.0)
        ]
        chosen = (rich[-1] if rich else sustained[-1])
        confidence = "high"
    elif pool:
        chosen = pool[-1]
        confidence = "medium"

    if chosen:
        total_in_p = len(chosen["frames"])
        scored = sorted(
            (
                (
                    f,
                    min(f["edge_energy"], 26.0) * 1.2
                    + min(f["sharp_edge_frac"], 0.35) * 48.0
                    + f["local_quiet"] * 20.0
                    + (8.0 - abs(((idx / (total_in_p - 1)) if total_in_p > 1 else 0.5) - 0.5) * 10.0),
                )
                for idx, f in enumerate(chosen["frames"])
            ),
            key=lambda x: x[1],
            reverse=True,
        )
        best = scored[0][0]
        p_start = round(float(chosen["frames"][0]["t"]), 2)
        p_end = round(float(chosen["frames"][-1]["t"]), 2)
        return {
            "loading_start_sec": p_start,
            "loading_frame_sec": round(float(best["t"]), 2),
            "fallbacks": [round(float(x[0]["t"]), 2) for x in scored[:4]],
            "detected": True,
            "confidence": confidence,
            "plateau_range": [p_start, p_end],
        }

    pre = [f for f in enriched if max(0.08, ps - 6.5) <= f["t"] <= ps + 0.2]
    pool_f = pre if pre else enriched
    visual = [f for f in pool_f if f["is_visual_ok"]]
    candidates = visual if visual else pool_f
    ranked = sorted(
        candidates,
        key=lambda f: min(f["edge_energy"], 24.0) * 1.2 + f["local_quiet"] * 18.0 - abs((ps - 2.2) - f["t"]) * 1.1,
        reverse=True,
    )
    best = ranked[0]
    ts = round(float(best["t"]), 2)
    return {
        "loading_start_sec": ts,
        "loading_frame_sec": ts,
        "fallbacks": [round(float(f["t"]), 2) for f in ranked[:4]],
        "detected": False,
        "confidence": "low",
        "plateau_range": None,
    }


def segment_timeline_runs(
    probes: List[Dict[str, Any]],
    duration: float,
    round_no: int = 3,
    is_hdr: bool = False,
) -> List[Dict[str, Any]]:
    """
    Segment coarse probes into 1..3 song runs and collect mid-song pauses.
    Mirrors js/video-9grid.js segmentTimelineRuns().
    """
    d = max(4.0, float(duration or 60.0))
    expect_multi = (int(round_no or 3) >= 3) and (d >= 150.0)

    if not probes:
        return [{"start_sec": round(min(2.0, d * 0.04), 2), "end_sec": round(max(3.0, d * 0.88), 2), "pauses": []}]

    raw_runs: List[Dict[str, Any]] = []
    cur: Optional[Dict[str, Any]] = None
    for idx, p in enumerate(probes):
        if p.get("is_play"):
            if cur is None:
                cur = {"start_idx": idx, "end_idx": idx, "start_sec": p["t"], "end_sec": p["t"], "pauses": []}
                raw_runs.append(cur)
            else:
                cur["end_idx"] = idx
                cur["end_sec"] = p["t"]
        else:
            cur = None

    if not raw_runs:
        return [{"start_sec": round(min(2.5, d * 0.04), 2), "end_sec": round(max(4.0, d * 0.88), 2), "pauses": []}]

    median_play_luma = _median_or([p["mean_luma"] for p in probes if p.get("is_play")], 65.0)

    def _analyze_gap(run_a: Dict[str, Any], run_b: Dict[str, Any]) -> Dict[str, Any]:
        gap_frames = probes[run_a["end_idx"] + 1 : run_b["start_idx"]]
        gap_dur = max(0.0, float(run_b["start_sec"]) - float(run_a["end_sec"]))
        static_frames = [f for f in gap_frames if f.get("is_static")]
        dimmed_static = [f for f in static_frames if f["mean_luma"] <= max(12.0, median_play_luma * 0.78)]
        scene_cuts = 0
        for i in range(len(static_frames) - 1):
            md, qf, _af, _gs = _diff_gray(
                static_frames[i]["luma"], static_frames[i]["mean_luma"],
                static_frames[i + 1]["luma"], static_frames[i + 1]["mean_luma"],
            )
            if md > 24.0 and qf < 0.55:
                scene_cuts += 1
        single_scene = len(static_frames) >= 1 and scene_cuts == 0
        is_pause_like = len(static_frames) >= 1 and (len(dimmed_static) >= 1 or (single_scene and gap_dur <= 42.0))
        mid_sec = static_frames[len(static_frames) // 2]["t"] if static_frames else (run_a["end_sec"] + run_b["start_sec"]) / 2.0
        return {
            "gap_dur": gap_dur,
            "static_frames": static_frames,
            "dimmed_count": len(dimmed_static),
            "scene_cuts": scene_cuts,
            "single_scene": single_scene,
            "is_pause_like": is_pause_like,
            "pause_obj": {
                "startSec": round(float(static_frames[0]["t"] if static_frames else run_a["end_sec"]), 2),
                "endSec": round(float(static_frames[-1]["t"] if static_frames else run_b["start_sec"]), 2),
                "midSec": round(float(mid_sec), 2),
                "durationSec": round(gap_dur, 1),
                "dimmed": len(dimmed_static) > 0,
            },
        }

    if not expect_multi:
        main_runs = [r for r in raw_runs if (r["end_sec"] - r["start_sec"]) >= 8.0 or len(raw_runs) == 1]
        chosen = main_runs if main_runs else raw_runs
        pauses: List[Dict[str, Any]] = []
        for i in range(len(chosen) - 1):
            g = _analyze_gap(chosen[i], chosen[i + 1])
            if g["static_frames"] and (g["dimmed_count"] > 0 or g["gap_dur"] >= 6.5):
                pauses.append(g["pause_obj"])
        return [{
            "start_sec": round(float(chosen[0]["start_sec"]), 2),
            "end_sec": round(float(chosen[-1]["end_sec"]), 2),
            "pauses": pauses,
        }]

    runs = [{**r, "pauses": []} for r in raw_runs]
    i = 0
    while i < len(runs) - 1:
        a, b = runs[i], runs[i + 1]
        dur_a = max(0.0, a["end_sec"] - a["start_sec"])
        dur_b = max(0.0, b["end_sec"] - b["start_sec"])
        g = _analyze_gap(a, b)
        combined = dur_a + dur_b

        is_tiny_intra = g["gap_dur"] <= 6.2 and g["scene_cuts"] == 0
        is_mid_pause = (
            (dur_a < 56.0 or dur_b < 56.0)
            and combined <= 215.0
            and g["gap_dur"] <= 75.0
            and (g["is_pause_like"] or (not g["static_frames"] and g["gap_dur"] <= 12.0))
        )
        is_center_dimmed = (
            combined <= 195.0
            and g["single_scene"]
            and g["dimmed_count"] > 0
            and g["gap_dur"] <= 38.0
        )

        if is_tiny_intra or is_mid_pause or is_center_dimmed:
            if g["static_frames"] and (g["dimmed_count"] > 0 or g["gap_dur"] >= 2.8):
                a["pauses"].append(g["pause_obj"])
            a["pauses"].extend(b["pauses"])
            a["end_idx"] = b["end_idx"]
            a["end_sec"] = b["end_sec"]
            runs.pop(i + 1)
        else:
            i += 1

    full_runs = [r for r in runs if (r["end_sec"] - r["start_sec"]) >= 48.0]
    if full_runs:
        selected = [r for r in runs if (r["end_sec"] - r["start_sec"]) >= 34.0]
    else:
        selected = sorted(runs, key=lambda r: r["end_sec"] - r["start_sec"], reverse=True)[:1]

    while len(selected) > 3:
        best_idx = -1
        best_score = -1e9
        for k in range(len(selected) - 1):
            a, b = selected[k], selected[k + 1]
            combined = (a["end_sec"] - a["start_sec"]) + (b["end_sec"] - b["start_sec"])
            g = _analyze_gap(a, b)
            sc = (
                (50.0 if combined <= 205.0 else -max(0.0, combined - 205.0))
                + (30.0 if g["dimmed_count"] > 0 else 0.0)
                + (20.0 if g["single_scene"] else 0.0)
                - g["scene_cuts"] * 25.0
                - g["gap_dur"] * 0.4
            )
            if sc > best_score:
                best_score = sc
                best_idx = k
        if best_idx == -1:
            break
        a, b = selected[best_idx], selected[best_idx + 1]
        g = _analyze_gap(a, b)
        if g["static_frames"] and (g["dimmed_count"] > 0 or g["gap_dur"] >= 2.8):
            a["pauses"].append(g["pause_obj"])
        a["pauses"].extend(b["pauses"])
        a["end_idx"] = b["end_idx"]
        a["end_sec"] = b["end_sec"]
        selected.pop(best_idx + 1)

    # If R3/R4 continuous 3-song video still merged 2 or 3 songs into an oversized run (>= 250s,
    # since no Phigros chart is >= 250s), split at strongest jacket/scene change + calm valley!
    while expect_multi and len(selected) < 3:
        big_idx = -1
        big_span = 0.0
        for k_i, r_item in enumerate(selected):
            sp = float(r_item["end_sec"]) - float(r_item["start_sec"])
            if sp >= 250.0 and sp > big_span:
                big_span = sp
                big_idx = k_i
        if big_idx == -1:
            break
        run = selected[big_idx]
        parts = 3 if (big_span >= 435.0 and len(selected) == 1) else 2
        target_frac = 1.0 / parts
        best_m = -1
        best_sc = -1e9
        for m in range(int(run["start_idx"]) + 1, int(run["end_idx"])):
            pm = probes[m]
            pt = float(pm["t"])
            if pt < float(run["start_sec"]) + 78.0 or pt > float(run["end_sec"]) - 78.0:
                continue
            bp = probes[max(int(run["start_idx"]), m - 4)]
            ap = probes[min(int(run["end_idx"]), m + 4)]
            scene_sc = 0.0
            if bp.get("luma") and ap.get("luma"):
                md_s, qf_s, _, _ = _diff_gray(bp["luma"], bp["mean_luma"], ap["luma"], ap["mean_luma"])
                scene_sc = min(md_s, 55.0) * 1.35 + (1.0 - qf_s) * 26.0
            valley_sc = (
                float(pm.get("quiet_frac", 0.0)) * 32.0
                - min(float(pm.get("motion", 0.0)), 42.0) * 0.65
                + (22.0 if (float(pm.get("mean_luma", 60.0)) < 18.0 or float(pm.get("mean_luma", 60.0)) > 220.0) else 0.0)
                + (16.0 if (pm.get("is_static") or not pm.get("is_play")) else 0.0)
            )
            frac = (pt - float(run["start_sec"])) / max(1.0, big_span)
            pos_sc = -abs(frac - target_frac) * 42.0
            tot_sc = scene_sc + valley_sc + pos_sc
            if tot_sc > best_sc:
                best_sc = tot_sc
                best_m = m
        if best_m == -1:
            break
        left_end = max(int(run["start_idx"]), best_m - 1)
        right_start = min(int(run["end_idx"]), best_m + 1)
        split_t = float(probes[best_m]["t"])
        left_run = {
            "start_idx": int(run["start_idx"]),
            "end_idx": left_end,
            "start_sec": float(run["start_sec"]),
            "end_sec": float(probes[left_end]["t"]),
            "pauses": [p for p in (run.get("pauses") or []) if float(p.get("midSec", 0)) < split_t - 4.0],
        }
        right_run = {
            "start_idx": right_start,
            "end_idx": int(run["end_idx"]),
            "start_sec": float(probes[right_start]["t"]),
            "end_sec": float(run["end_sec"]),
            "pauses": [p for p in (run.get("pauses") or []) if float(p.get("midSec", 0)) > split_t + 4.0],
        }
        selected[big_idx : big_idx + 1] = [left_run, right_run]

    return [
        {"start_sec": round(float(r["start_sec"]), 2), "end_sec": round(float(r["end_sec"]), 2), "pauses": r["pauses"]}
        for r in selected
    ]


def plan_multi_node_frames(
    songs: List[Dict[str, Any]],
    duration: float,
    min_frames: int = 12,
    max_frames: int = 24,
) -> List[Dict[str, Any]]:
    """
    Plan dynamic >= 12-frame (up to 24-frame) multi-node slots across all detected songs:
    Every song gets: loading (START) + stratified random play (PLAY, outside pauses) +
    ALL detected pauses (PAUSE, 2 frames for pauses >= 12s) + settlement (RESULT).
    """
    rng = secrets.SystemRandom()
    d = max(4.0, float(duration or 60.0))
    k = max(1, len(songs))
    min_total = max(12, int(min_frames))
    max_total = min(24, max(min_total, int(max_frames)))

    anchors_per_song: List[List[Dict[str, Any]]] = []
    for idx, song in enumerate(songs):
        song_idx = idx + 1
        arr: List[Dict[str, Any]] = [{
            "songIndex": song_idx,
            "nodeType": "loading",
            "t": song["loadingFrameSec"],
            "fallbacks": song.get("loadingFallbacks") or [],
            "detected": bool(song.get("loadingDetected")),
        }]
        max_p = 2 if k >= 3 else 4
        for p in (song.get("pauses") or [])[:max_p]:
            p_t = float(p.get("frameSec", p.get("midSec", song["playStartSec"])))
            arr.append({
                "songIndex": song_idx,
                "nodeType": "pause",
                "t": round(p_t, 2),
                "fallbacks": p.get("fallbacks") or [p.get("startSec"), p.get("endSec")],
                "suspectedRestart": False,
                "pauseDurationSec": p.get("durationSec"),
            })
            post_t = p.get("postResumeSec")
            if post_t is not None and float(post_t) > p_t + 1.0 and float(post_t) < float(song["settlementFrameSec"]) - 1.0:
                arr.append({
                    "songIndex": song_idx,
                    "nodeType": "post_pause",
                    "t": round(float(post_t), 2),
                    "fallbacks": [round(float(post_t) + 1.0, 2), round(float(post_t) - 0.8, 2)],
                    "suspectedRestart": False,
                })
        arr.append({
            "songIndex": song_idx,
            "nodeType": "settlement",
            "t": song["settlementFrameSec"],
            "fallbacks": song.get("settlementFallbacks") or [],
            "detected": bool(song.get("settlementDetected")),
        })
        anchors_per_song.append(arr)

    anchor_count = sum(len(a) for a in anchors_per_song)
    if anchor_count + k * 2 > max_total:
        for arr in anchors_per_song:
            seen_p = 0
            for j in range(len(arr) - 1, -1, -1):
                if arr[j]["nodeType"] == "pause":
                    seen_p += 1
                    if seen_p > 2:
                        arr.pop(j)

    anchor_count = sum(len(a) for a in anchors_per_song)
    base_play_per_song = 3 if k >= 3 else (4 if k == 2 else 10)
    desired_play = max(min_total - anchor_count, base_play_per_song * k)
    avail_play = max(k * 2, min(max_total - anchor_count, max(min_total - anchor_count, desired_play)))

    play_durs = [max(5.0, float(s["playEndSec"]) - float(s["playStartSec"])) for s in songs]
    tot_dur = sum(play_durs) or 1.0
    play_counts = [max(2, int((avail_play * pd) // tot_dur)) for pd in play_durs]
    cur_idx = 0
    while sum(play_counts) < avail_play:
        play_counts[cur_idx % k] += 1
        cur_idx += 1
    while sum(play_counts) > avail_play:
        dec = next((j for j, c in enumerate(play_counts) if c > 2), -1)
        if dec == -1:
            break
        play_counts[dec] -= 1

    all_slots: List[Dict[str, Any]] = []
    for i, song in enumerate(songs):
        song_idx = i + 1
        anchors = anchors_per_song[i]
        load_slot = next((a for a in anchors if a["nodeType"] == "loading"), None)
        settle_slot = next((a for a in anchors if a["nodeType"] == "settlement"), None)
        pause_slots = [a for a in anchors if a["nodeType"] in ("pause", "post_pause")]

        win_start = max(0.25, min(float(song["settlementFrameSec"]) - 2.0, float(song["playStartSec"])))
        win_end = max(win_start + 1.5, min(float(song["settlementFrameSec"]) - 0.8, float(song["playEndSec"])))
        pauses_sorted = sorted(
            [p for p in (song.get("pauses") or []) if p.get("startSec") is not None and p.get("endSec") is not None],
            key=lambda p: float(p["startSec"]),
        )
        spans: List[Tuple[float, float]] = []
        cursor = win_start
        for p in pauses_sorted:
            ps_t, pe_t = float(p["startSec"]), float(p["endSec"])
            if ps_t - 1.0 > cursor + 1.2:
                spans.append((cursor, min(win_end, ps_t - 1.0)))
            cursor = max(cursor, pe_t + 1.2)
        if win_end > cursor + 1.2:
            spans.append((cursor, win_end))
        if not spans:
            spans = [(win_start, win_end)]

        tot_active = sum(b - a for a, b in spans) or 1.0
        cnt = play_counts[i]
        play_slots: List[Dict[str, Any]] = []
        for j in range(cnt):
            lo = (tot_active * (j + 0.12)) / cnt
            hi = (tot_active * (j + 0.88)) / cnt
            pick_pos = rng.uniform(min(lo, hi), max(lo, hi))
            acc = 0.0
            t_pick = win_start + (win_end - win_start) * ((j + 0.5) / cnt)
            for sp_a, sp_b in spans:
                slen = sp_b - sp_a
                if pick_pos <= acc + slen:
                    t_pick = sp_a + (pick_pos - acc)
                    break
                acc += slen
            play_slots.append({
                "songIndex": song_idx,
                "nodeType": "play",
                "t": round(max(0.2, min(d - 0.2, t_pick)), 2),
                "fallbacks": [],
            })

        mid_slots = sorted(play_slots + pause_slots, key=lambda s: float(s["t"]))
        if load_slot:
            all_slots.append(load_slot)
        all_slots.extend(mid_slots)
        if settle_slot:
            all_slots.append(settle_slot)

    return all_slots


def compute_9grid_timestamps(
    duration: float,
    gameplay_window: Optional[Dict[str, Any]] = None,
) -> List[Tuple[str, float]]:
    """Backwards-compatible legacy 9-frame helper."""
    rng = secrets.SystemRandom()
    d = max(4.0, float(duration))

    def _rand(lo: float, hi: float) -> float:
        return round(rng.uniform(min(lo, hi), max(lo, hi)), 2)

    if gameplay_window and gameplay_window.get("play_start") is not None and gameplay_window.get("play_end") is not None:
        raw_settle = gameplay_window.get("settlement_sec")
        s_ts = max(0.4, min(d - 0.15, float(raw_settle))) if raw_settle is not None else max(0.4, d - 0.8)
        win_start = max(0.3, min(s_ts - 2.5, float(gameplay_window["play_start"])))
        win_end = max(win_start + 1.6, min(max(win_start + 1.6, s_ts - 0.8), float(gameplay_window["play_end"])))
        band_w = max(1.2, win_end - win_start) / 8.0
        pts = [(f"#{i + 1} 打歌随机", round(max(0.25, min(d - 0.25, _rand(win_start + i * band_w + band_w * 0.08, win_start + (i + 1) * band_w - band_w * 0.08))), 2)) for i in range(8)]
        pts.append(("#9 固定结算画面", round(max(0.3, min(d - 0.15, s_ts)), 2)))
        return pts

    play_start = min(1.5, d * 0.02)
    play_end = max(play_start + 2.0, d * 0.90)
    band_w = (play_end - play_start) / 8.0
    pts = [(f"#{i + 1} 打歌随机", round(max(0.25, min(d - 0.25, _rand(play_start + i * band_w + band_w * 0.08, play_start + (i + 1) * band_w - band_w * 0.08))), 2)) for i in range(8)]
    pts.append(("#9 固定结算画面", round(max(0.3, min(d - 0.15, max(play_end + 0.3, d - min(2.0, d * 0.05)))), 2)))
    return pts


def _build_range_times(start_sec: float, end_sec: float, step_sec: float, duration: float, max_count: int = 13) -> List[float]:
    lo = max(0.08, float(start_sec))
    hi = min(float(duration) - 0.12, float(end_sec))
    if hi - lo < 0.4:
        return [round(lo, 2)]
    cnt = max(3, min(max_count, round((hi - lo) / step_sec) + 1))
    return [round(lo + (hi - lo) * (i / max(1, cnt - 1)), 2) for i in range(cnt)]


def analyze_video_timeline_ffmpeg(
    ffmpeg_bin: str,
    video_path: Path,
    duration: float,
    round_no: int = 3,
    is_hdr: bool = False,
    hdr_label: str = "",
) -> Dict[str, Any]:
    """
    Zero-compute local multi-node timeline analyzer via FFmpeg raw 96x54 gray pipe.
    Detects up to 3 consecutive songs (for R3/R4) or 1 Course block (R1/R2), locating:
      - Song Loading/Intro screen (loadingStartSec, loadingFrameSec)
      - Mid-song Pauses (pause frames + suspected mid-song restart check)
      - Settlement screen (settlementStartSec, settlementFrameSec)
      - Exact inter-song gaps: next.loadingStartSec - prev.settlementStartSec <= 90s
    """
    mw, mh = 96, 54
    cx0, cx1, cy0, cy1 = 8, 88, 6, 48
    cw, ch = cx1 - cx0, cy1 - cy0
    frame_bytes = mw * mh
    round_mode = "course" if int(round_no or 3) <= 2 else "normal"

    def grab_crop(t: float) -> Optional[bytes]:
        ts = max(0.08, min(duration - 0.12, float(t)))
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
            st = y * mw + cx0
            out[idx : idx + cw] = raw[st : st + cw]
            idx += cw
        return bytes(out)

    def sample_single(t: float) -> Optional[Dict[str, Any]]:
        ts = round(max(0.08, min(duration - 0.12, float(t))), 2)
        g = grab_crop(ts)
        if not g:
            return None
        ml, std, ee, sef = _frame_stats_from_gray(g, cw, ch)
        return {"t": ts, "luma": g, "mean_luma": ml, "luma_std": std, "edge_energy": ee, "sharp_edge_frac": sef}

    def probe_pair(t: float) -> Optional[Dict[str, Any]]:
        t0 = max(0.10, min(duration - 0.55, float(t)))
        f0 = sample_single(t0)
        f1 = sample_single(min(duration - 0.10, t0 + 0.45))
        if not f0 or not f1:
            return None
        md, qf, af, gs = _diff_gray(f0["luma"], f0["mean_luma"], f1["luma"], f1["mean_luma"])
        return {**f0, "motion": md, "quiet_frac": qf, "active_frac": af, "global_shift": gs}

    # Short clip fast path
    if duration < 22.0:
        ps = max(0.4, duration * 0.12)
        rough_end = max(ps + 2.5, duration * 0.72)
        load_samples = [s for s in (sample_single(t) for t in _build_range_times(0.1, min(duration - 1.5, ps + 1.0), 0.7, duration, 7)) if s]
        load_res = score_loading_intro(load_samples, ps, is_hdr=is_hdr)
        tail_samples = [s for s in (sample_single(t) for t in _build_range_times(max(ps + 1.0, rough_end), duration - 0.15, 0.75, duration, 10)) if s]
        settle_res = score_settlement_tail(tail_samples, rough_end, duration, is_hdr=is_hdr)
        pe = max(ps + 1.6, min(rough_end, settle_res["settlement_sec"] - 0.8))
        song = {
            "index": 1,
            "loadingStartSec": load_res["loading_start_sec"],
            "loadingFrameSec": load_res["loading_frame_sec"],
            "loadingDetected": load_res["detected"],
            "loadingFallbacks": load_res["fallbacks"],
            "playStartSec": round(ps, 2),
            "playEndSec": round(pe, 2),
            "settlementStartSec": settle_res["settlement_start_sec"],
            "settlementFrameSec": settle_res["settlement_sec"],
            "settlementDetected": settle_res["detected"],
            "settlementFallbacks": settle_res["fallbacks"],
            "pauses": [],
            "suspectedRestart": False,
        }
        return {
            "round": int(round_no or 3),
            "roundMode": round_mode,
            "durationSeconds": round(duration, 1),
            "songs": [song],
            "gaps": [],
            "pauseCount": 0,
            "maxGapSec": None,
            "allGapsWithin90s": True,
            "suspectedRestart": False,
            "isHdr": is_hdr,
            "hdrLabel": hdr_label,
        }

    # Pass 1: Coarse sweep across full video
    target_coarse = max(36, min(88, round(duration / (4.4 if duration >= 300.0 else 2.8))))
    coarse_samples: List[Dict[str, Any]] = []
    for i in range(target_coarse):
        t = 0.4 + ((duration - 0.8) * i) / max(1, target_coarse - 1)
        s = sample_single(t)
        if s:
            coarse_samples.append(s)

    if len(coarse_samples) < 4:
        return {
            "round": int(round_no or 3),
            "roundMode": round_mode,
            "durationSeconds": round(duration, 1),
            "songs": [{
                "index": 1,
                "loadingStartSec": 1.0,
                "loadingFrameSec": 1.5,
                "loadingDetected": False,
                "loadingFallbacks": [1.5],
                "playStartSec": min(3.0, duration * 0.05),
                "playEndSec": max(4.0, duration * 0.88),
                "settlementStartSec": round(max(3.0, duration - 2.0), 2),
                "settlementFrameSec": round(max(3.0, duration - 1.5), 2),
                "settlementDetected": False,
                "settlementFallbacks": [round(max(3.0, duration - 1.5), 2)],
                "pauses": [],
                "suspectedRestart": False,
            }],
            "gaps": [],
            "pauseCount": 0,
            "maxGapSec": None,
            "allGapsWithin90s": True,
            "suspectedRestart": False,
            "isHdr": is_hdr,
            "hdrLabel": hdr_label,
        }

    coarse_diffs: List[Tuple[float, float]] = []
    for i, s in enumerate(coarse_samples):
        min_d, max_q = 99.0, 0.0
        if i > 0:
            md, qf, _, _ = _diff_gray(coarse_samples[i - 1]["luma"], coarse_samples[i - 1]["mean_luma"], s["luma"], s["mean_luma"])
            min_d, max_q = min(min_d, md), max(max_q, qf)
        if i < len(coarse_samples) - 1:
            md, qf, _, _ = _diff_gray(s["luma"], s["mean_luma"], coarse_samples[i + 1]["luma"], coarse_samples[i + 1]["mean_luma"])
            min_d, max_q = min(min_d, md), max(max_q, qf)
        coarse_diffs.append((min_d, max_q))

    median_luma_all = _median_or([s["mean_luma"] for s in coarse_samples], 60.0)
    play_diffs = [coarse_diffs[i][0] for i, s in enumerate(coarse_samples) if coarse_diffs[i][0] >= 14.0 and s["edge_energy"] >= 2.2]
    ref_motion = max(8.0, _median_or(play_diffs, 16.0))
    motion_floor = max(2.8, min(7.5, ref_motion * 0.24))

    confirm_indices = [
        i for i, s in enumerate(coarse_samples)
        if (coarse_diffs[i][0] <= 10.5 or coarse_diffs[i][1] >= 0.78 or (6.0 <= s["mean_luma"] < median_luma_all * 0.68))
    ]
    if len(confirm_indices) > 26:
        confirm_indices = [confirm_indices[(k * len(confirm_indices)) // 26] for k in range(26)]

    pair_map: Dict[int, Tuple[float, float, float, float]] = {}
    for idx in confirm_indices:
        base = coarse_samples[idx]
        nxt = sample_single(min(duration - 0.1, base["t"] + 0.55))
        if nxt:
            pair_map[idx] = _diff_gray(base["luma"], base["mean_luma"], nxt["luma"], nxt["mean_luma"])

    probes: List[Dict[str, Any]] = []
    for idx, s in enumerate(coarse_samples):
        cd_d, cd_q = coarse_diffs[idx]
        pair = pair_map.get(idx)
        motion = pair[0] if pair else cd_d
        quiet_frac = pair[1] if pair else cd_q
        active_frac = pair[2] if pair else (0.16 if cd_d >= 11.0 else 0.01)
        global_shift = pair[3] if pair else 0.0

        is_whiteout = s["mean_luma"] > (246.0 if is_hdr else 234.0) and s["edge_energy"] < 7.0
        is_blackout = s["mean_luma"] < (6.0 if is_hdr else 8.5)
        is_static = (not is_blackout) and (not is_whiteout) and (
            (quiet_frac >= 0.86 and motion <= 3.8 and active_frac <= 0.025 and global_shift <= 10.0) if pair else (cd_d <= 5.5 and cd_q >= 0.86)
        )
        is_play = (
            (not is_blackout) and (not is_whiteout) and (not is_static)
            and s["edge_energy"] >= (1.5 if is_hdr else 1.8)
            and (motion >= motion_floor or active_frac >= 0.028)
            and motion <= 84.0
            and global_shift <= 50.0
        )
        probes.append({**s, "motion": motion, "quiet_frac": quiet_frac, "active_frac": active_frac, "global_shift": global_shift, "is_static": is_static, "is_play": is_play})

    def _check_three_button_pause(frame: Dict[str, Any], ref_luma: float) -> Tuple[bool, bool]:
        luma = frame["luma"]
        def _bstats(x0f: float, x1f: float, y0f: float, y1f: float) -> Tuple[float, int, float]:
            x0, x1 = int(cw * x0f), max(int(cw * x0f) + 1, int(cw * x1f))
            y0, y1 = int(ch * y0f), max(int(ch * y0f) + 1, int(ch * y1f))
            s_v, max_v, bc, cnt = 0, 0, 0, 0
            for yy in range(y0, y1):
                off = yy * cw
                for xx in range(x0, x1):
                    v = luma[off + xx]
                    s_v += v
                    if v > max_v:
                        max_v = v
                    if v >= 145:
                        bc += 1
                    cnt += 1
            return s_v / max(1, cnt), max_v, bc / max(1, cnt)
        top_m, _, _ = _bstats(0.15, 0.85, 0.12, 0.30)
        bot_m, _, _ = _bstats(0.15, 0.85, 0.70, 0.88)
        veil_m = (top_m + bot_m) * 0.5
        peak_th = max(veil_m + 28.0, 72.0)
        hits = 0
        for x0f, x1f in ((0.20, 0.39), (0.41, 0.59), (0.61, 0.80)):
            _, mv, bf = _bstats(x0f, x1f, 0.38, 0.62)
            if mv >= peak_th and bf <= 0.45:
                hits += 1
        is_dim = frame["mean_luma"] <= max(68.0, ref_luma * 0.86) and veil_m <= 110.0
        return (hits >= 2 and is_dim), is_dim

    raw_songs = segment_timeline_runs(probes, duration, round_no=round_no, is_hdr=is_hdr)
    k_songs = len(raw_songs)
    coarse_step = duration / max(1, len(coarse_samples) - 1)

    songs: List[Dict[str, Any]] = []
    prev_settle_bound = 0.08
    for idx, seg in enumerate(raw_songs):
        next_start = raw_songs[idx + 1]["start_sec"] if idx < k_songs - 1 else duration

        refined_start = float(seg["start_sec"])
        if coarse_step > 2.2:
            lo = max(prev_settle_bound + 0.5, refined_start - coarse_step)
            hi = refined_start
            for _ in range(2):
                if hi - lo <= 1.3:
                    break
                mid = (lo + hi) / 2.0
                mp = probe_pair(mid)
                if mp and mp["mean_luma"] >= (6.0 if is_hdr else 8.5) and mp["motion"] >= motion_floor and mp["active_frac"] >= 0.022:
                    hi = mid
                else:
                    lo = mid
            refined_start = hi

        refined_end = float(seg["end_sec"])
        if coarse_step > 2.2:
            lo = refined_end
            hi = min(next_start - 0.5, duration - 0.3, refined_end + coarse_step)
            for _ in range(2):
                if hi - lo <= 1.3:
                    break
                mid = (lo + hi) / 2.0
                mp = probe_pair(mid)
                if mp and mp["mean_luma"] >= (6.0 if is_hdr else 8.5) and mp["motion"] >= motion_floor and mp["active_frac"] >= 0.022:
                    lo = mid
                else:
                    hi = mid
            refined_end = lo

        # Fine-scan Loading/Intro screen before refined_start
        load_times = _build_range_times(max(prev_settle_bound + 0.4, refined_start - 11.5), min(duration - 0.2, refined_start + 0.8), 0.9, duration, 12)
        load_samples = [s for s in (sample_single(t) for t in load_times) if s]
        load_res = score_loading_intro(load_samples, refined_start, is_hdr=is_hdr)

        # Fine-scan Settlement screen after refined_end
        settle_lo = max(refined_start + 2.0, refined_end + 0.5)
        max_hi = min(next_start - 2.5, refined_end + 24.0, duration - 0.15) if idx < k_songs - 1 else min(refined_end + 32.0, duration - 0.15)
        settle_hi = max(settle_lo + 1.2, max_hi)
        golden_end = min(settle_hi, settle_lo + 12.0)
        raw_st = _build_range_times(settle_lo, golden_end, 1.05, duration, 11)
        if settle_hi > golden_end + 1.5:
            raw_st.extend(_build_range_times(golden_end + 1.2, settle_hi, 3.6, duration, 5))
        if idx == k_songs - 1 and duration - 0.5 > settle_lo:
            raw_st.append(round(duration - 0.5, 2))
        raw_st.sort()
        st_times: List[float] = []
        for t in raw_st:
            if not st_times or t - st_times[-1] >= 0.45:
                st_times.append(t)
        settle_samples = [s for s in (sample_single(t) for t in st_times) if s]
        settle_res = score_settlement_tail(settle_samples, refined_end, duration, is_hdr=is_hdr)

        # Strict verification of candidate pauses:
        # Must be dead-frozen over ~1.25s + pass 3-button dimmed pause UI check (or >=3.2s dead freeze),
        # merge within 6s, and NEVER falsely flag 3-2-1 resume countdown as restart!
        merged_raw_pauses: List[Dict[str, Any]] = []
        for p in sorted(seg.get("pauses") or [], key=lambda x: float(x["startSec"])):
            if merged_raw_pauses and float(p["startSec"]) - float(merged_raw_pauses[-1]["endSec"]) <= 6.0:
                prev = merged_raw_pauses[-1]
                prev["endSec"] = max(float(prev["endSec"]), float(p["endSec"]))
                prev["midSec"] = round((float(prev["startSec"]) + float(prev["endSec"])) / 2.0, 2)
                prev["durationSec"] = round(max(float(prev["durationSec"]), float(prev["endSec"]) - float(prev["startSec"])), 1)
                prev["dimmed"] = bool(prev.get("dimmed") or p.get("dimmed"))
            else:
                merged_raw_pauses.append({**p})

        song_ref_luma = _median_or([pr["mean_luma"] for pr in probes if pr["is_play"] and refined_start <= pr["t"] <= refined_end], median_luma_all)
        refined_pauses: List[Dict[str, Any]] = []
        for p in merged_raw_pauses[:4]:
            pa = sample_single(max(refined_start + 0.5, float(p["midSec"]) - 0.55))
            pb = sample_single(float(p["midSec"]))
            pc = sample_single(min(refined_end - 0.5, float(p["midSec"]) + 0.65))
            if not (pa and pb and pc):
                continue
            md_ab, qf_ab, af_ab, gs_ab = _diff_gray(pa["luma"], pa["mean_luma"], pb["luma"], pb["mean_luma"])
            md_bc, qf_bc, af_bc, gs_bc = _diff_gray(pb["luma"], pb["mean_luma"], pc["luma"], pc["mean_luma"])
            md_ac, qf_ac, _, _ = _diff_gray(pa["luma"], pa["mean_luma"], pc["luma"], pc["mean_luma"])
            truly_frozen = (
                qf_ab >= 0.88 and md_ab <= 4.2 and af_ab <= 0.022 and gs_ab <= 9.0
                and qf_bc >= 0.88 and md_bc <= 4.2 and af_bc <= 0.022 and gs_bc <= 9.0
                and qf_ac >= 0.86 and md_ac <= 4.8
            )
            if not truly_frozen:
                continue
            looks_pause_ui, is_dim = _check_three_button_pause(pb, song_ref_luma)
            long_dead_freeze = float(p.get("durationSec") or 0) >= 3.2 and qf_ac >= 0.93 and md_ac <= 2.4
            if not looks_pause_ui and not long_dead_freeze:
                continue
            post_resume = round(min(refined_end - 0.6, float(p.get("endSec") or p["midSec"]) + 3.2), 2)
            refined_pauses.append({
                "startSec": p["startSec"],
                "endSec": p["endSec"],
                "midSec": p["midSec"],
                "frameSec": round(float(pb["t"]), 2),
                "postResumeSec": post_resume,
                "durationSec": p["durationSec"],
                "dimmed": bool(p.get("dimmed") or is_dim),
                "pauseButtonsHint": looks_pause_ui,
                "suspectedRestart": False,
                "fallbacks": [x for x in (p["midSec"], p["startSec"], p["endSec"]) if x is not None],
            })
        song_restart = False

        ps_final = max(0.25, min(settle_res["settlement_sec"] - 2.0, refined_start))
        pe_final = max(ps_final + 1.8, min(settle_res["settlement_sec"] - 0.8, refined_end))
        songs.append({
            "index": idx + 1,
            "loadingStartSec": load_res["loading_start_sec"],
            "loadingFrameSec": load_res["loading_frame_sec"],
            "loadingDetected": load_res["detected"],
            "loadingFallbacks": load_res["fallbacks"],
            "playStartSec": round(ps_final, 2),
            "playEndSec": round(pe_final, 2),
            "settlementStartSec": settle_res["settlement_start_sec"],
            "settlementFrameSec": settle_res["settlement_sec"],
            "settlementDetected": settle_res["detected"],
            "settlementFallbacks": settle_res["fallbacks"],
            "pauses": refined_pauses,
            "suspectedRestart": song_restart,
        })
        prev_settle_bound = max(prev_settle_bound, settle_res["settlement_sec"] + 0.5)

    gaps: List[Dict[str, Any]] = []
    for i in range(len(songs) - 1):
        prev_s, next_s = songs[i], songs[i + 1]
        gap_sec = round(max(0.0, float(next_s["loadingStartSec"]) - float(prev_s["settlementStartSec"])), 1)
        gaps.append({
            "fromSong": prev_s["index"],
            "toSong": next_s["index"],
            "settlementStartSec": prev_s["settlementStartSec"],
            "nextLoadingStartSec": next_s["loadingStartSec"],
            "gapSec": gap_sec,
            "limitSec": 90,
            "ok": gap_sec <= 90.0,
        })

    pause_count = sum(len(s["pauses"]) for s in songs)
    max_gap = max((g["gapSec"] for g in gaps), default=None)
    all_ok = all(g["ok"] for g in gaps)
    any_restart = any(s["suspectedRestart"] for s in songs)

    log(
        f"多节点时间轴分析完成 (R{round_no}): 检出 {len(songs)} 曲 | "
        + " / ".join(f"S{s['index']}({fmt_ts(s['loadingStartSec'])}->{fmt_ts(s['settlementStartSec'])})" for s in songs)
        + (f" | 曲间间隔: {', '.join(str(g['gapSec']) + 's' for g in gaps)}" if gaps else "")
        + (f" | 暂停: {pause_count}处" if pause_count else "")
        + (" | ⚠ 疑似曲中重开" if any_restart else "")
    )
    return {
        "round": int(round_no or 3),
        "roundMode": round_mode,
        "durationSeconds": round(duration, 1),
        "songs": songs,
        "gaps": gaps,
        "pauseCount": pause_count,
        "maxGapSec": max_gap,
        "allGapsWithin90s": all_ok,
        "suspectedRestart": any_restart,
        "isHdr": is_hdr,
        "hdrLabel": hdr_label,
    }


def _strip_internal_timeline_fields(tl: Dict[str, Any], frame_count: int, grid_cols: int, grid_rows: int, nodes: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "round": tl["round"],
        "roundMode": tl["roundMode"],
        "durationSeconds": tl["durationSeconds"],
        "frameCount": frame_count,
        "gridCols": grid_cols,
        "gridRows": grid_rows,
        "songs": [
            {
                "index": s["index"],
                "loadingStartSec": s["loadingStartSec"],
                "loadingFrameSec": s["loadingFrameSec"],
                "loadingDetected": s["loadingDetected"],
                "playStartSec": s["playStartSec"],
                "playEndSec": s["playEndSec"],
                "settlementStartSec": s["settlementStartSec"],
                "settlementFrameSec": s["settlementFrameSec"],
                "settlementDetected": s["settlementDetected"],
                "pauses": [
                    {
                        "startSec": p["startSec"],
                        "endSec": p["endSec"],
                        "midSec": p["midSec"],
                        "durationSec": p["durationSec"],
                        "dimmed": p["dimmed"],
                        "suspectedRestart": p["suspectedRestart"],
                    }
                    for p in s.get("pauses") or []
                ],
                "suspectedRestart": s["suspectedRestart"],
            }
            for s in tl["songs"]
        ],
        "gaps": tl["gaps"],
        "pauseCount": tl["pauseCount"],
        "maxGapSec": tl["maxGapSec"],
        "allGapsWithin90s": tl["allGapsWithin90s"],
        "suspectedRestart": tl["suspectedRestart"],
        "nodes": nodes,
        "isHdr": tl.get("isHdr", False),
        "hdrLabel": tl.get("hdrLabel", ""),
    }


def _draw_sheet_banner(draw: Any, canvas_w: int, header_h: int, tl: Dict[str, Any], frame_count: int) -> None:
    draw.rectangle([0, 0, canvas_w, header_h], fill=(12, 21, 40))
    draw.rectangle([0, header_h - 2, canvas_w, header_h], fill=(56, 189, 248))
    songs_str = " | ".join(
        f"S{s['index']} START {fmt_ts(s['loadingStartSec'])} -> RESULT {fmt_ts(s['settlementStartSec'])}"
        for s in tl["songs"]
    )
    line1 = f"Re:MRC R{tl['round']} Multi-Node Sheet | {frame_count} frames | Dur {fmt_ts(tl['durationSeconds'])} | {songs_str}"
    if tl["gaps"]:
        gaps_str = " / ".join(
            f"S{g['fromSong']}->S{g['toSong']}: {g['gapSec']}s ({'OK<=90s' if g['ok'] else 'OVER 90s!'})"
            for g in tl["gaps"]
        )
    else:
        gaps_str = f"Detected {len(tl['songs'])} song(s)"
    pause_str = f"Pauses: {tl['pauseCount']} (allowed)"
    restart_str = "Restart: AI-verified (3-btn pause + restart only)"
    line2 = f"Inter-song gaps (settle popup -> next load <=90s): {gaps_str}  |  {pause_str}  |  {restart_str}"
    alert = not tl["allGapsWithin90s"]
    draw.text((18, 12), line1, fill=(226, 241, 255))
    draw.text((18, 38), line2, fill=(251, 113, 133) if alert else (103, 232, 249))


def build_9grid_contact_sheet(
    video_path: Path,
    out_sheet_path: Path,
    baseline_save_path: Optional[Path] = None,
    round_no: int = 3,
) -> Dict[str, Any]:
    """
    Extract dynamic >= 12-frame (12–24 frames) multi-node HD JPEG contact sheet via FFmpeg.
    Preserves full iOS HDR (HLG / PQ / Dolby Vision 10-bit BT.2020) tone-mapping.
    """
    ffmpeg_bin = resolve_ffmpeg()
    vinfo = probe_video_info(ffmpeg_bin, video_path)
    duration = float(vinfo["duration"])
    is_hdr = bool(vinfo["is_hdr"])
    if is_hdr:
        log(f"检测到 HDR 视频 [{vinfo['hdr_label']}]，自动启用 HDR→SDR 色调映射抽帧")

    tl = analyze_video_timeline_ffmpeg(
        ffmpeg_bin, video_path, duration,
        round_no=round_no, is_hdr=is_hdr, hdr_label=str(vinfo.get("hdr_label") or ""),
    )
    slots = plan_multi_node_frames(tl["songs"], duration, min_frames=12, max_frames=24)
    out_sheet_path.parent.mkdir(parents=True, exist_ok=True)

    tile_w, tile_h = 640, 360
    sdr_vf = f"scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease,pad={tile_w}:{tile_h}:(ow-iw)/2:(oh-ih)/2:color=0x04060a,format=yuvj420p"
    hdr_vf_primary = (
        "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
        "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=pc,"
        f"scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease,"
        f"pad={tile_w}:{tile_h}:(ow-iw)/2:(oh-ih)/2:color=0x04060a,format=yuvj420p"
    )
    hdr_vf_fallback = (
        f"scale={tile_w}:{tile_h}:force_original_aspect_ratio=decrease,"
        f"pad={tile_w}:{tile_h}:(ow-iw)/2:(oh-ih)/2:color=0x04060a,"
        "eq=gamma=0.84:contrast=1.14:saturation=1.18,format=yuvj420p"
    )

    with tempfile.TemporaryDirectory(prefix="remrc_frames_") as tmpdir:
        tmp = Path(tmpdir)
        extracted_items: List[Tuple[Dict[str, Any], float, Path]] = []

        for idx, slot in enumerate(slots, start=1):
            fp = tmp / f"f{idx:02d}.jpg"
            ts = float(slot["t"])
            try_times = [ts]
            for alt in (slot.get("fallbacks") or []):
                if alt is not None and abs(float(alt) - ts) > 0.35:
                    try_times.append(float(alt))
            used_ts = ts
            vf_candidates = [hdr_vf_primary, hdr_vf_fallback, sdr_vf] if is_hdr else [sdr_vf]
            for cand_ts in try_times:
                ok = False
                for vf_chain in vf_candidates:
                    if fp.exists():
                        fp.unlink(missing_ok=True)
                    cmd = [
                        ffmpeg_bin, "-y",
                        "-ss", f"{max(0.05, min(duration - 0.1, cand_ts)):.2f}",
                        "-i", str(video_path),
                        "-frames:v", "1",
                        "-vf", vf_chain,
                        "-pix_fmt", "yuvj420p",
                        "-q:v", "3",
                        str(fp),
                    ]
                    subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                    if fp.exists() and fp.stat().st_size > 1200:
                        used_ts = cand_ts
                        ok = True
                        break
                if ok:
                    break
            if fp.exists():
                extracted_items.append((slot, used_ts, fp))

        if not extracted_items:
            raise RuntimeError(f"无法从视频抽帧: {video_path}")

        # Save first active PLAY frame as player's anti-proxy baseline if requested
        if baseline_save_path and not baseline_save_path.exists():
            first_play = next((it for it in extracted_items if it[0]["nodeType"] == "play"), extracted_items[0])
            baseline_save_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(first_play[2], baseline_save_path)

        frame_count = len(extracted_items)
        cols = 4
        rows = math.ceil(frame_count / cols)
        header_h = 64

        node_colors = {
            "loading": ((167, 139, 250), "START"),
            "play": ((56, 189, 248), "PLAY"),
            "pause": ((251, 191, 36), "PAUSE"),
            "post_pause": ((251, 146, 60), "AFTER"),
            "settlement": ((52, 211, 153), "RESULT"),
        }

        try:
            from PIL import Image, ImageDraw
            canvas = Image.new("RGB", (tile_w * cols, header_h + tile_h * rows), (7, 12, 23))
            draw = ImageDraw.Draw(canvas)
            _draw_sheet_banner(draw, tile_w * cols, header_h, tl, frame_count)

            k_songs = len(tl["songs"])
            for idx, (slot, ts, fp) in enumerate(extracted_items):
                col, row = idx % cols, idx // cols
                x0, y0 = col * tile_w, header_h + row * tile_h
                tile = Image.open(fp).convert("RGB")
                canvas.paste(tile, (x0, y0))

                nt = slot["nodeType"]
                col_rgb, tag_word = node_colors.get(nt, ((56, 189, 248), "PLAY"))
                if slot.get("suspectedRestart"):
                    col_rgb = (251, 113, 133)
                    tag_word = "PAUSE-RESTART?"
                elif nt == "settlement" and not slot.get("detected"):
                    col_rgb = (251, 191, 36)

                bw = 2 if nt == "play" else 4
                draw.rectangle([x0 + 1, y0 + 1, x0 + tile_w - 2, y0 + tile_h - 2], outline=col_rgb, width=bw)
                s_pre = f"S{slot['songIndex']} " if k_songs > 1 else ""
                tag = f"#{idx + 1} {s_pre}{tag_word} {fmt_ts(ts)}"
                box_w = min(tile_w - 20, max(145, len(tag) * 7 + 22))
                draw.rectangle([x0 + 8, y0 + 8, x0 + 8 + box_w, y0 + 34], fill=(7, 12, 23))
                draw.text((x0 + 15, y0 + 15), tag, fill=col_rgb)

            canvas.save(out_sheet_path, format="JPEG", quality=85, optimize=True)
        except ImportError:
            pattern = str(tmp / "f%02d.jpg")
            cmd = [
                ffmpeg_bin, "-y",
                "-i", pattern,
                "-vf", f"tile={cols}x{rows}:margin=4:padding=4:color=0x04060a",
                "-q:v", "4",
                str(out_sheet_path),
            ]
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

    nodes_meta = [
        {
            "index": i + 1,
            "songIndex": slot["songIndex"],
            "nodeType": slot["nodeType"],
            "t": round(ts, 2),
            "suspectedRestart": bool(slot.get("suspectedRestart")),
        }
        for i, (slot, ts, _) in enumerate(extracted_items)
    ]
    tl_clean = _strip_internal_timeline_fields(tl, len(extracted_items), cols, rows, nodes_meta)

    return {
        "duration_seconds": round(duration, 1),
        "frame_count": len(extracted_items),
        "frames": [{"label": f"#{n['index']} S{n['songIndex']} {n['nodeType']}", "timestamp": fmt_ts(n["t"])} for n in nodes_meta],
        "sheet_bytes": out_sheet_path.stat().st_size,
        "timeline_report": tl_clean,
    }


# ---------------------------------------------------------------------------
# Bilibili Zero-412 / Zero-Cookie Official HD Preview Sprite Slicer (videoshot)
# Upgraded to Dynamic >= 12-Frame Multi-Node Sheet (START / PLAY / PAUSE / RESULT)
# ---------------------------------------------------------------------------
def build_9grid_from_bilibili_videoshot(
    bvid: str,
    out_sheet_path: Path,
    baseline_save_path: Optional[Path] = None,
    round_no: int = 3,
) -> Optional[Dict[str, Any]]:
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
        if not images or len(indices) < 4:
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
                last_ex: Optional[Exception] = None
                for attempt in range(3):
                    try:
                        s_req = urllib.request.Request(full_u, headers=headers)
                        with urllib.request.urlopen(s_req, timeout=25) as sr:
                            raw_bytes = sr.read()
                        sprite_cache[sp_idx] = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
                        last_ex = None
                        break
                    except Exception as ex:
                        last_ex = ex
                        if attempt < 2:
                            time.sleep(1.2 * (attempt + 1))
                if last_ex is not None:
                    raise last_ex
            return sprite_cache[sp_idx]

        # Analyze full sprite timeline (all sprites are tiny, zero extra network requests!)
        all_samples: List[Dict[str, Any]] = []
        step_fi = max(1, total_frames // 96)
        for fi in range(0, total_frames, step_fi):
            sp_i = fi // per_sprite
            loc = fi % per_sprite
            sx0, sy0 = (loc % nx) * tw, (loc // nx) * th
            sp = get_sprite(sp_i)
            crop = sp.crop((sx0, sy0, min(sx0 + tw, sp.width), min(sy0 + th, sp.height))).resize((96, 54)).convert("L")
            g = crop.crop((8, 6, 88, 48)).tobytes()
            ml, std, ee, sef = _frame_stats_from_gray(g, 80, 42)
            all_samples.append({
                "fi": fi, "t": float(indices[fi]),
                "luma": g, "mean_luma": ml, "luma_std": std, "edge_energy": ee, "sharp_edge_frac": sef,
            })

        probes: List[Dict[str, Any]] = []
        for idx, s in enumerate(all_samples):
            min_d, max_q, active_f, gshift = 99.0, 0.0, 0.0, 0.0
            for nb in (idx - 1, idx + 1):
                if 0 <= nb < len(all_samples):
                    md, qf, af, gs = _diff_gray(s["luma"], s["mean_luma"], all_samples[nb]["luma"], all_samples[nb]["mean_luma"])
                    if md < min_d:
                        min_d, max_q, active_f, gshift = md, qf, af, gs
            is_black = s["mean_luma"] < 8.5
            is_white = s["mean_luma"] > 234.0 and s["edge_energy"] < 7.0
            is_static = (not is_black) and (not is_white) and max_q >= 0.86 and min_d <= 5.0 and active_f <= 0.028 and gshift <= 11.0
            is_play = (not is_black) and (not is_white) and (not is_static) and s["edge_energy"] >= 1.9 and min_d >= 3.5 and active_f >= 0.022 and gshift <= 48.0
            probes.append({**s, "motion": min_d, "quiet_frac": max_q, "active_frac": active_f, "global_shift": gshift, "is_static": is_static, "is_play": is_play})

        raw_songs = segment_timeline_runs(probes, duration, round_no=round_no, is_hdr=False)
        songs: List[Dict[str, Any]] = []
        prev_bound = 0.0
        for idx, seg in enumerate(raw_songs):
            nxt_s = raw_songs[idx + 1]["start_sec"] if idx < len(raw_songs) - 1 else duration
            load_samps = [p for p in probes if max(prev_bound, seg["start_sec"] - 14.0) <= p["t"] <= seg["start_sec"] + 1.5]
            load_res = score_loading_intro(load_samps, seg["start_sec"])
            settle_hi = min(nxt_s - 2.0, seg["end_sec"] + 28.0) if idx < len(raw_songs) - 1 else duration
            settle_samps = [p for p in probes if seg["end_sec"] <= p["t"] <= settle_hi]
            settle_res = score_settlement_tail(settle_samps, seg["end_sec"], duration)
            song_lumas = sorted([p["mean_luma"] for p in probes if seg["start_sec"] <= p["t"] <= seg["end_sec"] and p["is_play"]])
            song_ref_luma = song_lumas[len(song_lumas) // 2] if song_lumas else 70.0
            pauses_out = []
            for p in (seg.get("pauses") or []):
                near_p = [pr for pr in probes if p["startSec"] - 1.5 <= pr["t"] <= p["endSec"] + 1.5]
                if not near_p:
                    continue
                mid_pr = min(near_p, key=lambda pr: abs(pr["t"] - p["midSec"]))
                has_three_btn, _ = _check_three_button_pause(mid_pr["luma"], 80, 42, song_ref_luma)
                if not (has_three_btn or (p.get("durationSec", 0) >= 3.2 and mid_pr.get("quiet_frac", 0) >= 0.90)):
                    continue
                post_t = round(min(settle_res["settlement_sec"] - 1.2, p["endSec"] + 3.2), 2)
                pauses_out.append({
                    **p,
                    "frameSec": p["midSec"],
                    "postPauseSec": post_t,
                    "threeBtnHint": has_three_btn,
                    "suspectedRestart": False,
                    "fallbacks": [p["midSec"]],
                })
            songs.append({
                "index": idx + 1,
                "loadingStartSec": load_res["loading_start_sec"],
                "loadingFrameSec": load_res["loading_frame_sec"],
                "loadingDetected": load_res["detected"],
                "loadingFallbacks": load_res["fallbacks"],
                "playStartSec": round(max(0.2, min(settle_res["settlement_sec"] - 2.0, seg["start_sec"])), 2),
                "playEndSec": round(max(seg["start_sec"] + 1.5, min(settle_res["settlement_sec"] - 0.8, seg["end_sec"])), 2),
                "settlementStartSec": settle_res["settlement_start_sec"],
                "settlementFrameSec": settle_res["settlement_sec"],
                "settlementDetected": settle_res["detected"],
                "settlementFallbacks": settle_res["fallbacks"],
                "pauses": pauses_out,
                "suspectedRestart": False,
            })
            prev_bound = max(prev_bound, settle_res["settlement_sec"])

        gaps: List[Dict[str, Any]] = []
        for i in range(len(songs) - 1):
            gap_sec = round(max(0.0, float(songs[i + 1]["loadingStartSec"]) - float(songs[i]["settlementStartSec"])), 1)
            gaps.append({
                "fromSong": songs[i]["index"],
                "toSong": songs[i + 1]["index"],
                "settlementStartSec": songs[i]["settlementStartSec"],
                "nextLoadingStartSec": songs[i + 1]["loadingStartSec"],
                "gapSec": gap_sec,
                "limitSec": 90,
                "ok": gap_sec <= 90.0,
            })

        tl = {
            "round": int(round_no or 3),
            "roundMode": "course" if int(round_no or 3) <= 2 else "normal",
            "durationSeconds": round(duration, 1),
            "songs": songs,
            "gaps": gaps,
            "pauseCount": sum(len(s["pauses"]) for s in songs),
            "maxGapSec": max((g["gapSec"] for g in gaps), default=None),
            "allGapsWithin90s": all(g["ok"] for g in gaps),
            "suspectedRestart": False,
            "isHdr": False,
            "hdrLabel": "",
        }

        slots = plan_multi_node_frames(songs, max(10.0, duration), min_frames=12, max_frames=24)
        frame_count = len(slots)
        cols = 4
        rows = math.ceil(frame_count / cols)
        tile_w, tile_h, header_h = 560, 315, 64

        out_sheet_path.parent.mkdir(parents=True, exist_ok=True)
        canvas = Image.new("RGB", (tile_w * cols, header_h + tile_h * rows), (7, 12, 23))
        draw = ImageDraw.Draw(canvas)
        _draw_sheet_banner(draw, tile_w * cols, header_h, tl, frame_count)

        node_colors = {
            "loading": ((167, 139, 250), "START"),
            "play": ((56, 189, 248), "PLAY"),
            "pause": ((251, 191, 36), "PAUSE"),
            "post_pause": ((251, 146, 60), "AFTER"),
            "settlement": ((52, 211, 153), "RESULT"),
        }
        nodes_meta: List[Dict[str, Any]] = []
        k_songs = len(songs)
        baseline_saved = False

        for i, slot in enumerate(slots):
            fi = min(range(total_frames), key=lambda k_i: abs(float(indices[k_i]) - float(slot["t"])))
            real_ts = float(indices[fi])
            sp_idx = fi // per_sprite
            local_i = fi % per_sprite
            sx = (local_i % nx) * tw
            sy = (local_i // nx) * th
            sp_img = get_sprite(sp_idx)
            crop = sp_img.crop((sx, sy, min(sx + tw, sp_img.width), min(sy + th, sp_img.height)))
            crop.thumbnail((tile_w, tile_h))
            col, row = i % cols, i // cols
            x0, y0 = col * tile_w, header_h + row * tile_h
            canvas.paste(crop, (x0 + (tile_w - crop.width) // 2, y0 + (tile_h - crop.height) // 2))

            if baseline_save_path and not baseline_saved and slot["nodeType"] == "play" and not baseline_save_path.exists():
                baseline_save_path.parent.mkdir(parents=True, exist_ok=True)
                crop.save(baseline_save_path, format="JPEG", quality=88)
                baseline_saved = True

            nt = slot["nodeType"]
            col_rgb, tag_word = node_colors.get(nt, ((56, 189, 248), "PLAY"))
            if nt == "settlement" and not slot.get("detected"):
                col_rgb = (251, 191, 36)
            draw.rectangle([x0 + 1, y0 + 1, x0 + tile_w - 2, y0 + tile_h - 2], outline=col_rgb, width=(2 if nt == "play" else 3))
            s_pre = f"S{slot['songIndex']} " if k_songs > 1 else ""
            tag = f"#{i + 1} {s_pre}{tag_word} {fmt_ts(real_ts)}"
            box_w = min(tile_w - 16, max(135, len(tag) * 7 + 20))
            draw.rectangle([x0 + 6, y0 + 6, x0 + 6 + box_w, y0 + 30], fill=(7, 12, 23))
            draw.text((x0 + 12, y0 + 12), tag, fill=col_rgb)
            nodes_meta.append({"index": i + 1, "songIndex": slot["songIndex"], "nodeType": nt, "t": round(real_ts, 2), "suspectedRestart": False})

        canvas.save(out_sheet_path, format="JPEG", quality=86, optimize=True)
        tl_clean = _strip_internal_timeline_fields(tl, frame_count, cols, rows, nodes_meta)
        log(f"已通过 B 站官方高清预览流 (videoshot) 免下载生成 {frame_count} 帧多节点审阅图！总帧数={total_frames}，时长≈{int(duration)}s")
        return {
            "duration_seconds": round(duration, 1),
            "frame_count": frame_count,
            "frames": [{"label": f"#{n['index']} S{n['songIndex']} {n['nodeType']}", "timestamp": fmt_ts(n["t"])} for n in nodes_meta],
            "sheet_bytes": out_sheet_path.stat().st_size,
            "source": "bilibili_videoshot_hd",
            "timeline_report": tl_clean,
        }
    except Exception as e:
        log(f"B站 videoshot 提取失败，将回退 yt-dlp: {e}")
        return None


def resolve_b23_to_bvid(url: str) -> Optional[str]:
    if not url or "b23.tv" not in url.lower():
        return None
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"},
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
    m = re.search(r"drive\.google\.com/(?:file/d/|open\?id=)([a-zA-Z0-9_-]{15,})", url or "")
    return f"https://drive.google.com/uc?export=download&id={m.group(1)}" if m else None


# ---------------------------------------------------------------------------
# Video Download Helper
# ---------------------------------------------------------------------------
def acquire_video_for_group(group: Dict[str, Any], cfg: Dict[str, Any], work_dir: Path) -> Optional[Path]:
    local_dir = (GRADER_DIR / (cfg.get("local_videos_dir") or "./videos")).resolve()
    local_dir.mkdir(parents=True, exist_ok=True)

    sub_ids = [s["id"] for s in group["submissions"]]
    p_code = group.get("account_code") or ""
    rnd = group["round"]
    provider = group.get("handcam_provider") or ""
    url = group.get("handcam_url") or ""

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

    dl_url = resolve_public_gdrive_url(url) if provider == "gdrive" else url
    if provider in ("bilibili", "youtube", "gdrive", "direct") and dl_url:
        out_tpl = str(work_dir / f"dl_{sub_ids[0]}.%(ext)s")
        cmd = [
            sys.executable, "-m", "yt_dlp",
            "--no-playlist",
            "--socket-timeout", "20",
            "--retries", "3",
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
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="ignore", timeout=180)
        except subprocess.TimeoutExpired:
            log("yt-dlp 下载超时（>180s），已中止本轮尝试，稍后自动重试")
            group["_dl_error"] = "yt-dlp timeout (>180s)"
            return None
        if proc.returncode != 0:
            err_tail = (proc.stderr or proc.stdout or "").strip()[-400:]
            log(f"yt-dlp 下载失败: {err_tail}")
            group["_dl_error"] = err_tail
            return None
        for p in work_dir.glob(f"dl_{sub_ids[0]}.*"):
            if p.suffix.lower() in (".mp4", ".mkv", ".webm", ".mov"):
                return p
        return None

    if cfg.get("cloud_mode"):
        log(f"云端模式遇到网盘外链 [{p_code} R{rnd}] ({provider}): {url}，将标记为人工复核并保留提取码。")
        return None
    code_hint = f" (提取码: {group.get('handcam_code')})" if group.get("handcam_code") else ""
    log(f"等待本地网盘视频 [{p_code} R{rnd}]：请从 {url}{code_hint} 下载并保存为 {local_dir / f'{p_code}_R{rnd}.mp4'}，放好后脚本会自动识别批阅。")
    return None


# ---------------------------------------------------------------------------
# AI Multi-Node Contact Sheet Auditor (Vertex AI / AI Studio / OpenAI / Free Gemini CLI)
# ---------------------------------------------------------------------------
HANDCAM_AUDIT_PROMPT = """你是 Phigros 音游比赛「Re：幻律杯」的手元/屏元录像 AI 核验裁判。
下面提供了一张按时间顺序动态抽取的 **多节点高清录像审阅图（>= 12 帧，4 列排布，顶部含时间轴与曲间间隔横幅）**：
- **紫色标注 `启动` / `START`**：进入曲目启动页面（含曲师、谱师、画师、等级、曲绘与底部 tips）；
- **青色标注 `游玩` / `PLAY`**：剔除暂停区间后的曲中随机打歌画面；
- **黄色标注 `暂停` / `PAUSE`**：检出的候选曲中暂停画面；
- **橙色标注 `暂停后` / `AFTER`**：暂停结束后约 3 秒的恢复对照画面（用于核对是否正常继续还是点击了重开）；
- **绿色标注 `结算` / `RESULT`**：自动定位锁定的结算画面（含曲名、分数、ACC、课题总分等）。
若附带第二张图，则是该选手此前已通过核验的历史录像基准帧（用于排查跨轮异常）。

【重要赛制说明（务必严格遵守，严禁误判！）】
- 本赛事同时接受「实拍手元（handcam）」与「设备内录屏元（screen_recording）」，无需任何防伪口令！纯内录屏元完全合法，绝不因未拍到手指而扣分。
- **R1 / R2（课题模式）**：三首课题曲连续一镜完成，结尾统一展示课题结算画面。
- **R3 / R4（普通模式连打新规）**：
  1. 三首曲目必须**连续录制完成**（打歌顺序任意）；
  2. **曲间间隔 <= 90 秒**：从当前曲目**刚弹出结算画面**到下一首曲目**进入曲目启动页面**的间隔不得超过 90 秒（请结合顶部时间轴与各节点时间戳核验）；
  3. **R3 / R4 计分口径（极其重要！）**：普通模式 RKS **仅按 ACC (%) 计算**，不依赖普通模式总分（总分受连击影响且手填/OCR时经常为空或保留默认占位分 `990000`）。核对成绩时以 **ACC (%) 与曲名/难度** 为准，**绝不可仅因提交的普通模式总分是 `990000`/为空或与画面总分不同而判不符或拉高风险分！**
  4. **允许曲中暂停**：看到 Phigros 暂停界面（三个按钮）后选手点继续并经过 3-2-1 倒计时接着打完属于**完全合法行为**，绝不要因为正常暂停而扣分！
  5. **「曲中重开」严格判定标准（必须同时满足两条才算重开，严禁误判！）**：
     - **条件 A**：画面中**必须明确出现了 Phigros 暂停页面的三个按钮**（屏幕正中横向排列的「返回 ← / 重开 ↻ / 继续 ▶」三个白色图标按钮，背景变暗模糊）；
     - **条件 B**：**且在出现这三个暂停按钮之后**，紧接着出现**重新进入该曲目启动加载页**，或**分数归零（回到 0000000）/ 顶部进度条回退至开头 / Combo 清零重新开始打同一首曲子**。
     - **以下情况绝对不算重开（`suspected_restart` 必须填 false）**：
       * 画面中**没有出现**暂停页面的三个按钮（如谱面自带黑屏、演出停顿、变速/慢速段、闪白、判定线静止、换曲过渡等）；
       * 出现了三个暂停按钮，但随后经过 3-2-1 倒计时恢复游玩且分数与进度接着暂停前继续往后推进（属于合法暂停恢复）。
  6. **区分「抽帧采样局限」与「作弊风险」（防误伤！）**：
     - 12–24 帧审阅图是自动抽帧生成的，在竖屏/倒置手元、平板占比较小、或者切歌较快时，**抽帧漏掉 1–2 个中间结算页/启动页、或末帧刚好落到结束黑屏/收手机画面、或缩略图内数字较小偏模糊，属于抽帧器的技术局限，不是选手作弊迹象！**
     - R3/R4 选手已另外上传了高清单曲成绩结算截图。因此只要**全程游玩真实连贯、拍摄设备/环境/手部高度一致、无剪辑拼接、无三按钮暂停后重开、无同曲分数莫名回落、总时长符合三曲连打（约 5–14 分钟）且所有清晰可见的曲名与 ACC 均无矛盾**，即使有 1–2 个结算帧没被抽到或数字偏小看不清，也应果断判 **`verdict = "pass"`、风险分 `10–20`**（并在 reason 中客观写明哪几曲已直接核验即可），**不要因此打 35–45 分的 review！**

【本单提交信息与本地时间轴数据】
{submission_context}

【核验标准（逐项严谨判断）】
1. is_valid_gameplay: 游玩帧是否确为有效的 Phigros 真实游玩录像？
2. recording_type: 实拍手元填 "handcam"，设备内录填 "screen_recording"。
3. env_consistent: 全程画幅、界面风格、设备/拍摄环境与光照是否自然连贯一致？
4. matches_baseline_player: 若提供第二张历史基准帧，手型/设备/界面习惯是否一致？（无基准帧填 null）
5. result_matches_submission: 所有清晰可见的结算/选曲信息是否与提交无矛盾？（R3/R4 核对曲名与 ACC，忽略 990000 占位总分；若仅因抽帧漏拍个别结算页但可见部分均吻合且无矛盾，填 true 即可；仅当明确看到矛盾的 ACC/曲名/课题分时填 false）
6. inter_song_gaps_ok: 对 R3/R4 多曲连打，结合顶部横幅时间差与总时长（约 5–14 分钟且三曲自然推进），是否符合 <= 90 秒连续录制？（未发现超 90 秒证据且连贯正常填 true；R1/R2 填 null）
7. verified_pause_count: 你在画面中实际看到的、确有 Phigros 暂停三按钮界面出现的有效暂停次数（若候选暂停帧其实只是普通打歌慢速段而非三按钮暂停界面，不要计入，填 0）。
8. suspected_restart: 严格按「必须同时满足条件 A（出现暂停三按钮）+ 条件 B（其后重新开始同一曲）」判定！未同时满足一律填 false！
9. suspected_edit: 是否发现明显画面硬切、剪辑拼接或跨录像拼凑迹象？
10. risk_score (0–100) 与 verdict 标尺（严格校准，严禁滥打 25–45 分！）：
    - **5–18（"pass"）**：游玩真实连贯、环境一致、无剪辑、无三按钮重开、无同曲分数回落且可见曲目/ACC 无矛盾。常规合法录像请直接打 **5–15 分（pass）**（哪怕因自动抽帧局限漏拍 1–2 个结算页、竖屏小字看不清、或时间轴摘要缺失，只要无实质异常仍给 8–18 pass！）。
    - **21–60（"review"）**：仅在出现**明确实质疑点**时给出，例如：同一首曲子在录像中出现明显分数回落/疑似重打（如 65 万跌回 27 万）、清晰可见的结算 ACC 与提交相差 >0.15%、清晰可见的曲目与提交完全不符、总时长明显异常偏长(>18分钟)或偏短、或环境/机位出现可疑突变。
    - **61–100（"flag"）**：确认三按钮暂停后曲中重开、确认曲间间隔 > 90 秒、明显视频剪辑拼接、或结算 ACC/曲目确凿造假。
11. verdict: 严格取 "pass"（0–20）、"review"（21–60）、"flag"（61–100）。

严格只输出纯 JSON（不要额外文字）：
{{
  "is_valid_gameplay": true,
  "recording_type": "handcam",
  "env_consistent": true,
  "matches_baseline_player": null,
  "result_matches_submission": true,
  "inter_song_gaps_ok": true,
  "verified_pause_count": 0,
  "suspected_restart": false,
  "suspected_edit": false,
  "risk_score": 10,
  "verdict": "pass",
  "reason": "一句话中文结论（供网页直接展示）",
  "detailed_findings": "逐节点核验细节（启动页、曲中游玩、三按钮暂停与恢复核查、曲间间隔与结算分核对）"
}}"""


def _extract_json(text: str) -> Dict[str, Any]:
    s = re.sub(r"^```(?:json)?\s*", "", (text or "").strip(), flags=re.I)
    s = re.sub(r"\s*```$", "", s)
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        a, b = s.find("{"), s.rfind("}")
        if a != -1 and b > a:
            return json.loads(s[a : b + 1])
        raise


def _is_placeholder_secret(val: str) -> bool:
    s = str(val or "").strip()
    if not s or len(s) < 8:
        return True
    if any(ord(ch) > 127 for ch in s):
        return True
    if any(ch.isspace() for ch in s):
        return True
    low = s.lower()
    for pat in ("your_", "placeholder", "example", "changeme", "aizasy...", "grader_secret"):
        if pat in low:
            return True
    return False


def _parse_api_keys(vision_cfg: Dict[str, Any]) -> List[str]:
    keys: List[str] = []
    raw_list = vision_cfg.get("api_keys")
    if isinstance(raw_list, list):
        for k in raw_list:
            ks = str(k or "").strip()
            if ks and not _is_placeholder_secret(ks) and ks not in keys:
                keys.append(ks)
    for field in (vision_cfg.get("api_key"), os.environ.get("VISION_API_KEYS"), os.environ.get("VISION_API_KEY")):
        raw_s = str(field or "").strip()
        if not raw_s or any(ord(ch) > 127 for ch in raw_s):
            continue
        for part in re.split(r"[,;\s]+", raw_s):
            if part and not _is_placeholder_secret(part) and part not in keys:
                keys.append(part)
    return keys


def _detect_protocol(base_url: str) -> str:
    low = (base_url or "").lower()
    if "aiplatform.googleapis.com" in low:
        return "vertex_express"
    if "generativelanguage.googleapis.com" in low and "/openai" not in low:
        return "google_native"
    return "openai"


def _post_vision_http(
    base_url: str,
    api_key: str,
    target_model: str,
    prompt: str,
    images_b64: List[str],
    with_structured: bool = True,
) -> str:
    proto = _detect_protocol(base_url)
    base = base_url.rstrip("/")

    if proto == "vertex_express":
        # Official Vertex AI Express Mode native REST:
        # https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent
        if "/publishers/google/models" in base:
            url = f"{base}/{target_model}:generateContent"
        else:
            url = f"{base}/v1/publishers/google/models/{target_model}:generateContent"
        parts: List[Dict[str, Any]] = [{"text": prompt}]
        for b64 in images_b64:
            parts.append({"inlineData": {"mimeType": "image/jpeg", "data": b64}})
        gen_cfg: Dict[str, Any] = {"temperature": 0.1, "maxOutputTokens": 4096}
        if with_structured:
            gen_cfg["responseMimeType"] = "application/json"
        payload = {"contents": [{"role": "user", "parts": parts}], "generationConfig": gen_cfg}
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
            "User-Agent": "reMRC-grader/2.0",
        }
        req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=95) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        return "".join(
            p.get("text", "") for p in ((body.get("candidates") or [{}])[0].get("content") or {}).get("parts", [])
        )

    if proto == "google_native":
        if "/models" in base:
            url = f"{base}/{target_model}:generateContent"
        else:
            url = f"{base}/v1beta/models/{target_model}:generateContent"
        parts = [{"text": prompt}]
        for b64 in images_b64:
            parts.append({"inlineData": {"mimeType": "image/jpeg", "data": b64}})
        gen_cfg = {"temperature": 0.1, "maxOutputTokens": 4096}
        if with_structured:
            gen_cfg["responseMimeType"] = "application/json"
        payload = {"contents": [{"role": "user", "parts": parts}], "generationConfig": gen_cfg}
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
            "User-Agent": "reMRC-grader/2.0",
        }
        req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=95) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        return "".join(
            p.get("text", "") for p in ((body.get("candidates") or [{}])[0].get("content") or {}).get("parts", [])
        )

    # OpenAI-compatible /chat/completions (works with Gemini OpenAI compat, local CLI proxy, OpenRouter, etc.)
    content_parts: List[Dict[str, Any]] = [{"type": "text", "text": prompt}]
    for b64 in images_b64:
        content_parts.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}})
    payload = {
        "model": target_model,
        "temperature": 0.1,
        "max_tokens": 4096,
        "messages": [{"role": "user", "content": content_parts}],
    }
    if with_structured:
        payload["response_format"] = {"type": "json_object"}
        if "gemini" in target_model.lower():
            payload["reasoning_effort"] = "low"
    headers = {
        "Content-Type": "application/json",
        "User-Agent": "reMRC-grader/2.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    url = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=95) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    return str(((body.get("choices") or [{}])[0].get("message") or {}).get("content") or "")


def find_agy_cli() -> Optional[str]:
    return shutil.which("agy") or shutil.which("agy.exe") or shutil.which("agy.cmd")


def call_antigravity_cli_vision(
    prompt: str,
    image_paths: List[Path],
    model_name: str = "gemini-helium-medium",
) -> str:
    """
    Invoke official Google Antigravity CLI (`agy`) in non-interactive print mode (`-p`).
    Uses the user's existing Antigravity login (zero API key, zero billing, Helium vision by default).
    Writes prompt.txt + copied image(s) into an isolated temp dir with `--add-dir` so long Chinese
    prompts and Windows paths with spaces work 100% reliably.
    """
    agy_bin = find_agy_cli()
    if not agy_bin:
        raise RuntimeError("未检测到 Antigravity CLI (`agy`)，请先安装: irm https://antigravity.google/cli/install.ps1 | iex")

    with tempfile.TemporaryDirectory(prefix="remrc_agy_", ignore_cleanup_errors=True) as tmpdir:
        tmp = Path(tmpdir)
        prompt_file = tmp / "prompt.txt"
        prompt_file.write_text(prompt, encoding="utf-8")

        img_refs: List[str] = []
        for idx, src in enumerate(image_paths):
            dst = tmp / f"img{idx}.jpg"
            shutil.copy2(src, dst)
            img_refs.append(f"`{dst}`")

        target_model = (model_name or os.environ.get("AGY_VISION_MODEL") or "gemini-helium-medium").strip()
        last_agy_err = ""
        for attempt in range(3):
            extra_hint = (
                " IMPORTANT: Your previous attempt failed because a disallowed command tool was called or output was empty. "
                "Do NOT invoke Bash, shell, python, or any command tool!"
                if attempt > 0 else ""
            )
            short_p = (
                f"STRICT TOOL POLICY: Use ONLY the read_file tool to read `{prompt_file}` and inspect the image(s) {', '.join(img_refs)}. "
                "NEVER call Bash, shell, terminal, run_command, write, or any other tool. "
                "Follow every instruction in prompt.txt strictly and reply with ONLY the raw JSON object (no markdown fences, no extra commentary)."
                + extra_hint
            )
            cmd = [
                agy_bin,
                "-p", short_p,
                "--output-format", "json",
                "--disable-slash-commands",
                "--add-dir", str(tmp),
            ]
            if target_model and target_model.lower() not in ("auto", "default"):
                cmd.extend(["--model", target_model])
                if not re.search(r"-(?:low|medium|high|xhigh|max)$", target_model, re.I):
                    cmd.extend(["--effort", "low"])
            else:
                cmd.extend(["--effort", "low"])

            log(f"正在调用 Antigravity CLI (agy, model={target_model or 'default'}, attempt={attempt + 1}/3) 进行多模态视觉核验…")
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
                last_agy_err = f"Antigravity CLI (agy) exit={proc.returncode}: {(err or out)[-300:]}"
                log(f"agy 第 {attempt + 1} 次调用异常: {last_agy_err}")
                continue

            try:
                wrapper = json.loads(out)
                if isinstance(wrapper, dict):
                    is_agy_envelope = any(k in wrapper for k in ("conversation_id", "denied_actions", "num_turns", "duration_seconds", "usage"))
                    if wrapper.get("status") not in (None, "SUCCESS"):
                        last_agy_err = f"Antigravity CLI status={wrapper.get('status')}: {out[-260:]}"
                        log(f"agy 第 {attempt + 1} 次状态异常: {last_agy_err}")
                        continue
                    resp_txt = wrapper.get("response")
                    if isinstance(resp_txt, str) and resp_txt.strip():
                        return resp_txt.strip()
                    if is_agy_envelope:
                        # NEVER return the raw agy CLI envelope as an audit report (would cause fake risk=50 with empty reason!)
                        denied = wrapper.get("denied_actions")
                        last_agy_err = f"Antigravity CLI 返回空 response (denied_actions={denied})"
                        log(f"agy 第 {attempt + 1} 次返回空内容，准备重试: {last_agy_err}")
                        continue
            except json.JSONDecodeError:
                pass

            if out:
                return out
            last_agy_err = f"Antigravity CLI 返回空输出: {err[-200:]}"
            log(f"agy 第 {attempt + 1} 次返回空输出，准备重试…")

        raise RuntimeError(last_agy_err or "Antigravity CLI 连续 3 次未返回有效核验 JSON")


def call_gemini_cli_vision(
    prompt: str,
    image_paths: List[Path],
    candidate_models: List[str],
    agy_model: str = "gemini-helium-medium",
) -> str:
    """
    Invoke official CLI vision backend:
      1. Prefer Antigravity CLI (`agy`, Google's official replacement for personal Gemini CLI)
      2. Fallback to legacy `@google/gemini-cli` only if `agy` is unavailable
    """
    if find_agy_cli():
        return call_antigravity_cli_vision(prompt, image_paths, model_name=agy_model)

    cli_bin = shutil.which("gemini") or shutil.which("gemini.cmd")
    if not cli_bin:
        raise RuntimeError(
            "未检测到 Antigravity CLI (`agy`) 或 `gemini` CLI！请运行 `irm https://antigravity.google/cli/install.ps1 | iex` 安装 Antigravity CLI。"
        )

    with tempfile.TemporaryDirectory(prefix="remrc_gcli_") as tmpdir:
        tmp = Path(tmpdir)
        at_refs: List[str] = []
        for idx, src in enumerate(image_paths):
            dst = tmp / f"img{idx}.jpg"
            shutil.copy2(src, dst)
            at_refs.append(f"@{dst.name}")

        short_p = f"{' '.join(at_refs)} Analyze the attached image(s) strictly following the instructions provided via stdin. Output raw JSON only."
        last_err = ""
        for model_name in candidate_models:
            log(f"尝试调用免费 Gemini CLI 视觉模型: {model_name}")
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
                last_err = f"gemini CLI ({model_name}) 超时"
                log(last_err)
                continue

            out = (proc.stdout or "").strip()
            err = (proc.stderr or "").strip()
            if proc.returncode != 0:
                last_err = f"gemini CLI ({model_name}) exit={proc.returncode}: {(err or out)[-300:]}"
                log(last_err)
                continue

            # Parse CLI JSON wrapper `{"response": "...", "error": null}` if present
            try:
                wrapper = json.loads(out)
                if isinstance(wrapper, dict):
                    if wrapper.get("error"):
                        last_err = f"gemini CLI ({model_name}) error: {wrapper['error']}"
                        log(last_err)
                        continue
                    if isinstance(wrapper.get("response"), str) and wrapper["response"].strip():
                        return wrapper["response"].strip()
            except json.JSONDecodeError:
                pass

            if out:
                return out
            last_err = f"gemini CLI ({model_name}) 返回空输出: {err[-200:]}"

        raise RuntimeError(f"免费 Gemini CLI 所有候选模型均失败: {last_err}")


def grade_contact_sheet_with_ai(
    sheet_path: Path,
    baseline_path: Optional[Path],
    group: Dict[str, Any],
    meta: Dict[str, Any],
    vision_cfg: Dict[str, Any],
    vision_backend: str = "auto",
) -> Dict[str, Any]:
    backend = (vision_backend or vision_cfg.get("backend") or os.environ.get("VISION_BACKEND") or "auto").lower()
    base_url = (vision_cfg.get("base_url") or "https://generativelanguage.googleapis.com/v1beta/openai").rstrip("/")
    primary_model = (vision_cfg.get("model") or "gemini-4-hydrogen").strip()

    # Build >= gemini-3.8-flash model cascade
    candidate_models: List[str] = [primary_model]
    if "googleapis.com" in base_url.lower() or backend in ("cli", "auto") or "gemini" in primary_model.lower():
        for fb in GEMINI_HIGH_TIER_CASCADE:
            if fb not in candidate_models:
                candidate_models.append(fb)

    tl_report = meta.get("timeline_report")
    sub_summary = {
        "round": group["round"],
        "mode": "课题模式(三曲连打)" if group["round"] <= 2 else "普通模式(三曲连续录制 · 曲间间隔<=90s · 允许暂停 · 禁止曲中重开)",
        "player": f"{group.get('account_code', '')} {group.get('player_name', '')}",
        "player_initial_rks": group.get("initial_rks"),
        "video_duration_seconds": meta.get("duration_seconds"),
        "contact_sheet_frames": meta.get("frame_count", 12),
        "timeline_report": tl_report,
        "charts_submitted": [
            {
                "song": s["song"],
                "difficulty": s["difficulty"],
                "constant": s["constant"],
                "score": (None if (int(group["round"]) >= 3 and s.get("score") == 990000 and abs(float(s.get("acc", 0)) * 100 - 99.0) > 0.02) else s.get("score")),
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

    image_paths = [sheet_path]
    if baseline_path and baseline_path.exists():
        image_paths.append(baseline_path)
    images_b64 = [base64.b64encode(p.read_bytes()).decode("ascii") for p in image_paths]

    raw_text: Optional[str] = None
    last_err = ""

    # Path A: HTTP API (Vertex AI Express / Google Native / OpenAI-compat + multi-key + backup endpoint)
    api_keys = _parse_api_keys(vision_cfg)
    is_local_proxy = any(h in base_url.lower() for h in ("127.0.0.1", "localhost"))
    if backend in ("api", "auto") and (api_keys or is_local_proxy):
        endpoints: List[Tuple[str, List[str], List[str]]] = [
            (base_url, api_keys or [""], candidate_models),
        ]
        backup_url = (vision_cfg.get("backup_base_url") or os.environ.get("VISION_BACKUP_BASE_URL") or "").strip()
        backup_key = (vision_cfg.get("backup_api_key") or os.environ.get("VISION_BACKUP_API_KEY") or "").strip()
        backup_model = (vision_cfg.get("backup_model") or os.environ.get("VISION_BACKUP_MODEL") or "gemini-3.8-flash").strip()
        if backup_url:
            bk_models = [backup_model] + [m for m in GEMINI_HIGH_TIER_CASCADE if m != backup_model]
            endpoints.append((backup_url.rstrip("/"), [backup_key], bk_models))

        for ep_url, ep_keys, ep_models in endpoints:
            for key_idx, api_key in enumerate(ep_keys):
                for m_name in ep_models:
                    try:
                        log(f"尝试调用视觉模型 ({_detect_protocol(ep_url)} key#{key_idx + 1}): {m_name}")
                        raw_text = _post_vision_http(ep_url, api_key, m_name, prompt, images_b64, with_structured=True)
                        if raw_text.strip():
                            break
                    except urllib.error.HTTPError as e:
                        err_txt = e.read().decode("utf-8", "ignore")[:300]
                        last_err = f"HTTP {e.code} ({m_name}): {err_txt}"
                        log(f"模型 {m_name} 返回 {e.code}: {err_txt}")
                        if e.code == 400:
                            try:
                                raw_text = _post_vision_http(ep_url, api_key, m_name, prompt, images_b64, with_structured=False)
                                if raw_text.strip():
                                    break
                            except urllib.error.HTTPError as e2:
                                last_err = f"HTTP {e2.code} ({m_name} fallback): {e2.read().decode('utf-8', 'ignore')[:250]}"
                                continue
                        if e.code in (401, 402, 403, 429):
                            # Quota / key exhausted -> rotate to next API key or backup endpoint!
                            break
                        if e.code in (404, 500, 502, 503):
                            continue
                    except Exception as ex:
                        last_err = f"{m_name}: {ex}"
                        log(f"接口异常 ({m_name}): {ex}")
                        continue
                if raw_text and raw_text.strip():
                    break
            if raw_text and raw_text.strip():
                break

    # Try parsing API output; if API returned unparseable/empty text in auto mode, fall back to Antigravity CLI (agy)!
    report: Optional[Dict[str, Any]] = None
    if raw_text and raw_text.strip():
        try:
            parsed_api = _extract_json(raw_text)
            if isinstance(parsed_api, dict) and parsed_api.get("verdict"):
                report = parsed_api
            else:
                last_err = f"API 返回缺少 verdict 字段: {raw_text[:160]}"
        except Exception as parse_ex:
            last_err = f"API 返回无法解析为 JSON: {parse_ex}"
            log(f"{last_err}，准备切换备用通道…")

    # Path B: Official CLI fallback / direct mode (Antigravity `agy` CLI preferred, legacy `gemini` CLI fallback)
    if report is None:
        has_cli = bool(find_agy_cli() or shutil.which("gemini") or shutil.which("gemini.cmd"))
        if backend in ("cli", "agy") or (backend == "auto" and has_cli):
            if last_err:
                log(f"主 API 额度用完或识别失败（{last_err[:120]}），自动无缝切换至 Antigravity CLI (agy)…")
            agy_model = (vision_cfg.get("agy_model") or os.environ.get("AGY_VISION_MODEL") or "gemini-helium-medium").strip()
            cli_text = call_gemini_cli_vision(prompt, image_paths, candidate_models, agy_model=agy_model)
            parsed_cli = _extract_json(cli_text)
            if (
                not isinstance(parsed_cli, dict)
                or parsed_cli.get("verdict") not in ("pass", "review", "flag")
                or parsed_cli.get("risk_score") is None
            ):
                raise RuntimeError(f"CLI 返回无效核验报告（缺少 verdict/risk_score），已中止写入以避免误标高风险: {cli_text[:220]}")
            report = parsed_cli
        else:
            raise RuntimeError(f"所有视觉模型均调用失败: {last_err or '未配置 API Key 且未安装 Antigravity CLI (agy)'}")
    if tl_report:
        report["timeline_report"] = tl_report

    # Normalize risk_score & verdict consistency
    try:
        report["risk_score"] = max(0, min(100, int(round(float(report.get("risk_score") or 0)))))
    except Exception:
        report["risk_score"] = 12
    if report.get("verdict") == "pass" and report["risk_score"] > 20:
        report["risk_score"] = 18

    # Deterministic Rule Guard 1: R3/R4 inter-song gap > 90s violation (with +6s coarse-scan jitter grace)
    # (Mid-song restart MUST be visually confirmed by Vision AI: 3 pause buttons + subsequent restart!)
    if int(group["round"]) >= 3 and isinstance(tl_report, dict):
        hard_bad_gaps = [g for g in (tl_report.get("gaps") or []) if float(g.get("gapSec") or 0) > 96.0]
        soft_bad_gaps = [g for g in (tl_report.get("gaps") or []) if 90.0 < float(g.get("gapSec") or 0) <= 96.0]
        if hard_bad_gaps:
            report["inter_song_gaps_ok"] = False
            report["risk_score"] = max(int(report.get("risk_score") or 0), 68)
            report["verdict"] = "flag"
            gap_desc = "、".join(f"曲{g['fromSong']}→曲{g['toSong']}间隔 {g['gapSec']}s" for g in hard_bad_gaps)
            report["reason"] = f"{report.get('reason', '')}（✕ R{group['round']} 曲间间隔超 90 秒：{gap_desc}，违反连续录制规则）"
        elif soft_bad_gaps and report.get("inter_song_gaps_ok") is False:
            report["risk_score"] = max(int(report.get("risk_score") or 0), 28)
            if report.get("verdict") == "pass":
                report["verdict"] = "review"
            gap_desc = "、".join(f"曲{g['fromSong']}→曲{g['toSong']}约 {g['gapSec']}s" for g in soft_bad_gaps)
            report["reason"] = f"{report.get('reason', '')}（⚠ R{group['round']} 曲间间隔接近 90 秒上限：{gap_desc}，建议核对）"
    if int(group["round"]) >= 3 and report.get("suspected_restart") is True:
        report["risk_score"] = max(int(report.get("risk_score") or 0), 62)
        if report.get("verdict") == "pass":
            report["verdict"] = "review"

    # Deterministic Rule Guard 2: extreme skill spike (calibrated for high-constant R3/R4 16.7–18.0 pools!)
    init_rks = float(group.get("initial_rks") or 0)
    if init_rks > 0:
        max_single = max(float(s.get("single_rks") or s.get("singleRks") or 0) for s in group["submissions"])
        spike = max_single - init_rks
        if spike >= 1.65:
            report["risk_score"] = max(int(report.get("risk_score") or 0), 30)
            if report.get("verdict") == "pass":
                report["verdict"] = "review"
            report["reason"] = f"{report.get('reason', '')}（⚡ 异常暴走提醒：单曲 rks {max_single:.2f} 显著高于初始 rks {init_rks:.2f}（+{spike:.2f}），建议抽看核验）"
        elif spike >= 1.25:
            report["reason"] = f"{report.get('reason', '')}（注：单曲 rks {max_single:.2f} 表现亮眼，高于参考 rks {init_rks:.2f}）"

    # Deterministic Rule Guard 3: abnormal short duration (only when duration > 0 is known!)
    dur = float(meta.get("duration_seconds") or 0)
    if group["round"] <= 2 and 0 < dur < 180:
        report["risk_score"] = max(int(report.get("risk_score") or 0), 55)
        if report.get("verdict") == "pass":
            report["verdict"] = "review"
        report["reason"] = f"{report.get('reason', '')}（⚠ 课题模式三曲录像仅 {int(dur)} 秒，时长异常偏短）"
    elif group["round"] >= 3 and len(group["submissions"]) >= 3 and 0 < dur < 200:
        report["risk_score"] = max(int(report.get("risk_score") or 0), 55)
        if report.get("verdict") == "pass":
            report["verdict"] = "review"
        report["reason"] = f"{report.get('reason', '')}（⚠ R{group['round']} 三曲连续录像仅 {int(dur)} 秒，时长异常偏短）"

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


_ADMIN_JWT_CACHE: Dict[str, Any] = {"token": "", "fetched_at": 0.0}


def _obtain_admin_jwt(cfg: Dict[str, Any]) -> str:
    now = time.time()
    if _ADMIN_JWT_CACHE.get("token") and now - float(_ADMIN_JWT_CACHE.get("fetched_at") or 0) < 43200:
        return str(_ADMIN_JWT_CACHE["token"])
    acc = (os.environ.get("REMRC_ADMIN_ACCOUNT") or cfg.get("admin_account") or "").strip()
    pwd = (os.environ.get("REMRC_ADMIN_PASSWORD") or cfg.get("admin_password") or "").strip()
    if not acc or not pwd:
        return ""
    login_url = f"{_api_base(cfg)}/login"
    req = urllib.request.Request(
        login_url,
        data=json.dumps({"accountCode": acc, "password": pwd}).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "reMRC-grader/2.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    tok = str(data.get("token") or "").strip()
    if tok:
        _ADMIN_JWT_CACHE["token"] = tok
        _ADMIN_JWT_CACHE["fetched_at"] = now
    return tok


def _cloud_headers(cfg: Dict[str, Any], include_json: bool = False, require_auth: bool = True) -> Dict[str, str]:
    headers = {
        "User-Agent": "reMRC-grader/2.0",
    }
    secret = (os.environ.get("GRADER_SECRET") or cfg.get("grader_secret") or "").strip()
    admin_token = (os.environ.get("REMRC_ADMIN_TOKEN") or cfg.get("admin_token") or "").strip()
    if not admin_token and (cfg.get("admin_account") or os.environ.get("REMRC_ADMIN_ACCOUNT")):
        try:
            admin_token = _obtain_admin_jwt(cfg)
        except Exception as auth_ex:
            log(f"管理员账号登录换取 JWT 失败: {auth_ex}")
    if secret and not _is_placeholder_secret(secret):
        headers["X-Grader-Secret"] = secret
    elif admin_token and not _is_placeholder_secret(admin_token):
        headers["Authorization"] = f"Bearer {admin_token}"
    elif require_auth:
        raise RuntimeError(
            "grader/config.json 中的 grader_secret 尚未配置（当前为中文占位符或空值），无法向 Supabase 回写审核结果！"
            "请填入与 Supabase Secrets / GitHub Secrets 一致的 GRADER_SECRET（或填 admin_account + admin_password）。"
        )
    anon = (cfg.get("supabase_anon_key") or "").strip()
    if anon and not any(ord(ch) > 127 for ch in anon):
        headers["apikey"] = anon
    if include_json:
        headers["Content-Type"] = "application/json"
    return headers


def fetch_pending_from_cloud(cfg: Dict[str, Any]) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    if (cfg.get("mode") or "supabase").lower() == "supabase":
        sb_url = cfg["supabase_url"].rstrip("/")
        anon = (cfg.get("supabase_anon_key") or "sb_publishable_UewHiiwiizCINsTJaw3waA_EtrqTO4K").strip()
        h = {"apikey": anon, "Accept": "application/json", "User-Agent": "reMRC-grader/2.0"}
        if anon.startswith("eyJ"):
            h["Authorization"] = f"Bearer {anon}"
        last_ex: Optional[Exception] = None
        for attempt in range(2):
            try:
                # Lightweight polling: skip unused tournament_config (saves 90%+ egress!) and select only needed columns.
                qs = urllib.parse.urlencode({
                    "select": "id,round,team_id,player_id,mode,slot_type,song,difficulty,constant,score,acc,single_rks,handcam_raw,handcam_provider,handcam_bvid,handcam_url,handcam_code,handcam_status,contact_sheet_url,submitted_at,players:players_public(id,account_code,name,initial_rks)",
                    "or": "(handcam_status.eq.pending,and(handcam_status.eq.ai_review,contact_sheet_url.is.null))",
                    "order": "submitted_at.asc",
                })
                sub_req = urllib.request.Request(f"{sb_url}/rest/v1/submissions?{qs}", headers=h)
                rows = json.loads(urllib.request.urlopen(sub_req, timeout=20).read().decode("utf-8"))
                if cfg.get("cloud_mode"):
                    rows = [
                        r for r in rows
                        if r.get("handcam_status") == "pending"
                        or (r.get("handcam_status") == "ai_review" and r.get("handcam_provider") in ("bilibili", "youtube", "gdrive", "direct"))
                    ]
                return {}, rows
            except urllib.error.HTTPError as e:
                # Do NOT retry or fallback-hammer on HTTP 402 (exceed_egress_quota)!
                if e.code == 402:
                    raise
                last_ex = e
                if attempt == 0:
                    time.sleep(1.0)
            except Exception as e:
                last_ex = e
                if attempt == 0:
                    time.sleep(1.0)
        log(f"扩展拉取失败，回退至 /grader/pending: {last_ex}")

    url = f"{_api_base(cfg)}/grader/pending"
    req = urllib.request.Request(url, headers=_cloud_headers(cfg))
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return data.get("config") or {}, data.get("pending") or []
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")[:300]
        if e.code == 403:
            print(f"::error::GRADER_SECRET 不匹配 (HTTP 403): {body}", flush=True)
        else:
            print(f"::error::拉取待审手元失败 ({url}) HTTP {e.code}: {body}", flush=True)
        raise


def push_report_to_cloud(
    cfg: Dict[str, Any],
    sub_ids: List[str],
    report: Dict[str, Any],
    sheet_path: Optional[Path],
    existing_sheet_url: Optional[str] = None,
) -> None:
    url = f"{_api_base(cfg)}/grader/report"
    payload: Dict[str, Any] = {
        "submissionIds": sub_ids,
        "verdict": report.get("verdict", "review"),
        "riskScore": int(report.get("risk_score", 50)),
        "report": report,
    }
    if existing_sheet_url:
        payload["contactSheetUrl"] = existing_sheet_url
    elif sheet_path and sheet_path.exists():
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
        log(f"已同步回写云端 ({len(sub_ids)} 条) -> 状态: {res.get('status')} | 多节点审阅图: {res.get('contactSheetUrl')}")
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "ignore")[:300]
        print(f"::error::回写审核结果失败 ({url}) HTTP {e.code}: {body}", flush=True)
        raise


def _download_existing_sheet(sheet_url: str, dest_path: Path) -> int:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    last_ex: Optional[Exception] = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(sheet_url, headers={"User-Agent": "reMRC-grader/2.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if len(data) < 1024:
                raise RuntimeError(f"审阅图体积异常偏小 ({len(data)} bytes)")
            dest_path.write_bytes(data)
            return len(data)
        except Exception as ex:
            last_ex = ex
            if attempt < 2:
                time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"下载已上传多节点审阅图失败: {last_ex}")


def process_pending_batch(cfg: Dict[str, Any], vision_backend: str = "auto") -> int:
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

    # Fail fast BEFORE spending AI vision calls if cloud write-back credentials are missing/placeholder!
    if mode in ("cloudflare", "supabase"):
        _cloud_headers(cfg, require_auth=True)

    grouped: Dict[Tuple[str, int, str], Dict[str, Any]] = {}
    for row in pending_rows:
        pid = row.get("player_id") or row.get("playerId")
        rnd = int(row["round"])
        hurl = row.get("handcam_url") or row.get("handcamUrl") or row["id"]
        key = (pid, rnd, hurl)
        if key not in grouped:
            pinfo = row.get("players") or {}
            existing_rep = row.get("ai_report") if isinstance(row.get("ai_report"), dict) else {}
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
                "existing_sheet_url": row.get("contact_sheet_url") or row.get("contactSheetUrl") or None,
                "existing_timeline_report": existing_rep.get("timeline_report") if isinstance(existing_rep.get("timeline_report"), dict) else None,
                "submissions": [],
            }
        else:
            if not grouped[key].get("existing_sheet_url") and (row.get("contact_sheet_url") or row.get("contactSheetUrl")):
                grouped[key]["existing_sheet_url"] = row.get("contact_sheet_url") or row.get("contactSheetUrl")
            existing_rep = row.get("ai_report") if isinstance(row.get("ai_report"), dict) else {}
            if not grouped[key].get("existing_timeline_report") and isinstance(existing_rep.get("timeline_report"), dict):
                grouped[key]["existing_timeline_report"] = existing_rep.get("timeline_report")
        grouped[key]["submissions"].append(row)

    graded_count = 0
    with tempfile.TemporaryDirectory(prefix="remrc_dl_") as dl_tmp:
        for group in grouped.values():
            sub_ids = [s["id"] for s in group["submissions"]]
            rnd = int(group["round"])
            sheet_name = f"sheet_{group['account_code'] or group['player_id']}_R{rnd}_{int(time.time())}.jpg"
            sheet_path = sheets_dir / sheet_name
            baseline_path = baselines_dir / f"{group['player_id']}.jpg"
            existing_baseline = baseline_path if baseline_path.exists() else None
            existing_sheet_url = group.get("existing_sheet_url")

            meta = None
            video_path = None

            # Priority 0: Browser already extracted & uploaded multi-node contact sheet (local_9grid etc.)
            if existing_sheet_url:
                try:
                    log(f"命中云端已保存多节点审阅图 [{group['account_code']} R{rnd}]，直接下载并送审…")
                    sz = _download_existing_sheet(existing_sheet_url, sheet_path)
                    tl_saved = group.get("existing_timeline_report")
                    dur_saved = float(tl_saved.get("durationSeconds") or 0) if isinstance(tl_saved, dict) else 0.0
                    fc_saved = int(tl_saved.get("frameCount") or 12) if isinstance(tl_saved, dict) else 12
                    meta = {
                        "duration_seconds": round(dur_saved, 1),
                        "timestamps": [],
                        "frame_count": fc_saved,
                        "sheet_bytes": sz,
                        "source": "existing_contact_sheet",
                        "timeline_report": tl_saved,
                    }
                except Exception as dl_sheet_err:
                    log(f"下载已有审阅图失败 [{group['account_code']} R{rnd}]: {dl_sheet_err}")
                    existing_sheet_url = None
                    meta = None

            bvid = group.get("handcam_bvid")
            if meta is None and group.get("handcam_provider") == "bilibili" and not bvid and group.get("handcam_url"):
                resolved_bv = resolve_b23_to_bvid(group["handcam_url"])
                if resolved_bv:
                    log(f"已自动还原 B 站短链 {group['handcam_url']} -> {resolved_bv}")
                    bvid = resolved_bv
                    group["handcam_bvid"] = resolved_bv

            if meta is None and group.get("handcam_provider") == "bilibili" and bvid:
                log(f"优先使用 B 站官方高清预览雪碧图 (videoshot) 批阅 [{group['account_code']} R{rnd} {bvid}] …")
                meta = build_9grid_from_bilibili_videoshot(bvid, sheet_path, baseline_save_path=None, round_no=rnd)

            if meta is None:
                video_path = acquire_video_for_group(group, cfg, Path(dl_tmp))
                if not video_path:
                    if cfg.get("cloud_mode") and mode in ("cloudflare", "supabase"):
                        provider = group.get("handcam_provider") or "other"
                        dl_err = str(group.get("_dl_error") or "")
                        if provider == "bilibili":
                            reason = "云端暂未获取到该 B 站视频预览流（可能是新投稿转码中或错设成「仅自己可见」），将在下轮自动重试或由选手/主办方点下方按钮补抽多节点核验图。"
                            risk, verdict = 40, "review"
                        else:
                            code_txt = f"（提取码：{group.get('handcam_code')}）" if group.get("handcam_code") else ""
                            reason = f"该网盘外链{code_txt}要求账号登录下载，云端无法免登抓取；请选手或主办方点击弹窗底部「⚡ 选本地视频自动 AI 核验」即可自动通过（无需上传原视频）。"
                            risk, verdict = 25, "review"
                        fallback_report = {
                            "is_valid_gameplay": None,
                            "recording_type": None,
                            "env_consistent": None,
                            "matches_baseline_player": None,
                            "result_matches_submission": None,
                            "inter_song_gaps_ok": None,
                            "suspected_restart": None,
                            "suspected_edit": None,
                            "risk_score": risk,
                            "verdict": verdict,
                            "reason": reason,
                            "detailed_findings": f"provider={provider}, url={group.get('handcam_url')} {dl_err[:200]}",
                        }
                        push_report_to_cloud(cfg, sub_ids, fallback_report, None)
                        graded_count += len(sub_ids)
                    continue

            log(f"正在准备动态多节点审阅图（>=12 帧）与 AI 核验 [{group['account_code']} R{rnd}] …")
            try:
                if meta is None and video_path is not None:
                    meta = build_9grid_contact_sheet(video_path, sheet_path, baseline_save_path=None, round_no=rnd)
                log(f"审阅图就绪: {sheet_path.name} ({meta.get('frame_count', 12)} 帧 · {meta['sheet_bytes'] // 1024} KB · 时长 {meta['duration_seconds']}s)")

                log("正在调用多模态 AI 进行多节点时间轴与手元/屏元核验…")
                report = grade_contact_sheet_with_ai(
                    sheet_path, existing_baseline, group, meta, cfg.get("vision_api") or {}, vision_backend=vision_backend
                )
                log(f"AI 批阅结果: verdict={report.get('verdict')} risk={report.get('risk_score')} | {report.get('reason')}")
            except Exception as group_err:
                print(f"::error::批阅 [{group['account_code']} R{rnd}] 失败: {group_err}", flush=True)
                continue

            if report.get("verdict") == "pass" and not baseline_path.exists():
                if video_path is not None:
                    build_9grid_contact_sheet(video_path, sheet_path, baseline_save_path=baseline_path, round_no=rnd)
                elif group.get("handcam_bvid"):
                    build_9grid_from_bilibili_videoshot(group["handcam_bvid"], sheet_path, baseline_save_path=baseline_path, round_no=rnd)

            if mode in ("cloudflare", "supabase"):
                push_report_to_cloud(cfg, sub_ids, report, sheet_path, existing_sheet_url=existing_sheet_url)
            else:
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
                log(f"已回写本地 {json_path.name} 与审阅图 ./data/sheets/{sheet_name}")

            graded_count += len(sub_ids)

    return graded_count


def load_config_from_env() -> Dict[str, Any]:
    return {
        "mode": (os.environ.get("GRADER_MODE") or "supabase").lower(),
        "cloud_mode": True,
        "supabase_url": (os.environ.get("SUPABASE_URL") or "").strip(),
        "supabase_function_path": (os.environ.get("SUPABASE_FUNCTION_PATH") or "swift-handler/api").strip(),
        "supabase_anon_key": (os.environ.get("SUPABASE_ANON_KEY") or "sb_publishable_UewHiiwiizCINsTJaw3waA_EtrqTO4K").strip(),
        "cloudflare_api_url": (os.environ.get("CLOUDFLARE_API_URL") or "").strip(),
        "grader_secret": (os.environ.get("GRADER_SECRET") or "").strip(),
        "local_videos_dir": "./videos",
        "contact_sheets_dir": "./output_sheets",
        "baselines_dir": "./baselines",
        "vision_api": {
            "backend": (os.environ.get("VISION_BACKEND") or "auto").strip(),
            "base_url": (os.environ.get("VISION_BASE_URL") or "https://generativelanguage.googleapis.com/v1beta/openai").strip(),
            "model": (os.environ.get("VISION_MODEL") or "gemini-4-hydrogen").strip(),
            "api_key": (os.environ.get("VISION_API_KEY") or "").strip(),
            "backup_base_url": (os.environ.get("VISION_BACKUP_BASE_URL") or "").strip(),
            "backup_api_key": (os.environ.get("VISION_BACKUP_API_KEY") or "").strip(),
            "backup_model": (os.environ.get("VISION_BACKUP_MODEL") or "gemini-3.8-flash").strip(),
        },
        "bilibili_cookies_file": (os.environ.get("BILIBILI_COOKIES_FILE") or "").strip(),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Re：幻律杯 多节点手元 AI 自动批阅脚本（>=12帧 · 支持 Vertex AI / 免费 Gemini CLI）")
    parser.add_argument("--watch", action="store_true", help="后台常驻轮询新提交")
    parser.add_argument("--cloud", action="store_true", help="从环境变量读取密钥（GitHub Actions 24h 无人值守云端模式）")
    parser.add_argument("--vision-backend", choices=["", "auto", "api", "cli", "agy"], default="", help="视觉推理通道：留空按 config.json，或显式指定 agy / cli / auto / api")
    parser.add_argument("--video", type=str, help="单视频本地快速测试路径")
    parser.add_argument("--round", type=int, default=3, help="单视频测试轮次（1-2=课题模式，3-4=普通三曲连打<=90s）")
    parser.add_argument("--song", type=str, default="Igallta", help="单视频测试曲名")
    parser.add_argument("--score", type=int, default=988420, help="单视频测试分数")
    parser.add_argument("--sheet-only", action="store_true", help="仅生成多节点审阅图，不调 AI")
    args = parser.parse_args()

    if args.video:
        vp = Path(args.video).resolve()
        out_sheet = GRADER_DIR / "output_sheets" / f"test_{vp.stem}_R{args.round}_sheet.jpg"
        meta = build_9grid_contact_sheet(vp, out_sheet, round_no=args.round)
        log(f"单视频多节点审阅图已生成: {out_sheet} ({meta['frame_count']} 帧 · {meta['sheet_bytes'] // 1024} KB · 时长 {meta['duration_seconds']}s)")
        if meta.get("timeline_report"):
            log(f"时间轴报告: {json.dumps(meta['timeline_report'], ensure_ascii=False)}")
        if args.sheet_only:
            return
        cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8")) if CONFIG_PATH.exists() else load_config_from_env()
        acc = args.score / 1_000_000.0
        rks = round((((acc * 100.0 - 55.0) / 45.0) ** 2) * 16.1, 4) if acc >= 0.7 else 0.0
        group = {
            "round": args.round, "account_code": "TEST", "player_name": "本地测试", "initial_rks": 16.0,
            "submissions": [{"id": "test-1", "song": args.song, "difficulty": "IN", "constant": 16.1, "score": args.score, "acc": acc, "single_rks": rks}],
        }
        report = grade_contact_sheet_with_ai(out_sheet, None, group, meta, cfg.get("vision_api") or {}, vision_backend=args.vision_backend)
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
        interval = max(120, int(cfg.get("poll_interval_seconds") or 180))
        log(f"启动多节点手元 AI 批阅守护模式（通道={args.vision_backend}，每 {interval} 秒检查一次，按 Ctrl+C 退出）…")
        while True:
            sleep_sec = interval
            try:
                if not args.cloud and CONFIG_PATH.exists():
                    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
                    interval = max(120, int(cfg.get("poll_interval_seconds") or 180))
                    sleep_sec = interval
                n = process_pending_batch(cfg, vision_backend=args.vision_backend)
                if n > 0:
                    log(f"本轮完成 {n} 条手元批阅并已同步至网站。")
            except KeyboardInterrupt:
                break
            except urllib.error.HTTPError as e:
                if e.code == 402:
                    sleep_sec = 1800
                    log(f"Supabase 流量配额受限 (HTTP 402)，自动退避休眠 {sleep_sec // 60} 分钟以避免继续消耗请求…")
                else:
                    log(f"批阅轮询异常: {e}")
            except Exception as e:
                log(f"批阅轮询异常: {e}")
            time.sleep(sleep_sec)
    else:
        n = process_pending_batch(cfg, vision_backend=args.vision_backend)
        log(f"批阅任务结束，共处理 {n} 条记录。")


if __name__ == "__main__":
    main()
