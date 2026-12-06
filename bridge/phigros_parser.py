"""
Shared Phigros Chart Matcher, Vision Parser, Mathematical Cross-Verifier,
and Re：幻律杯 (MIRAGE RHYTHM CUP) Rule Validator for the WeChat Bridge.
"""

from __future__ import annotations

import base64
import difflib
import io
import json
import mimetypes
import re
import unicodedata
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROUND_DEFS = {
    1: {"no": 1, "multiplier": 11, "mode": "course", "modeCn": "课题模式", "sealed": False},
    2: {"no": 2, "multiplier": 13, "mode": "course", "modeCn": "课题模式", "sealed": False},
    3: {"no": 3, "multiplier": 15, "mode": "normal", "modeCn": "普通模式", "sealed": False},
    4: {"no": 4, "multiplier": 17, "mode": "normal", "modeCn": "普通模式", "sealed": False},
    5: {"no": 5, "multiplier": None, "mode": None, "modeCn": "待公布", "sealed": True},
}

PHIGROS_VISION_PROMPT = """你是专业的 Phigros（菲格罗斯）音游结算图精准识别引擎。请判断这张图片是否为 Phigros 结算图（普通模式或课题模式），若是则精准提取所有字段。

1. 普通模式（mode = "normal"）：
   - 左侧斜切曲绘卡：曲名 + 难度（EZ/HD/IN/AT Lv.XX）
   - 右上：7位补零分数（0000000~1000000）、评级（φ/V/S/A/B/C/F）
   - 右中：Max Combo、Accuracy（如 99.45%）
   - 右下：Perfect / Good / Bad / Miss / Early / Late
   - 顶部右上角：玩家昵称与 RKS

2. 课题模式（mode = "course"）：
   - 三曲连打严判，无连击分，单曲满分 1,000,000，总分满分 3,000,000
   - 包含课题牌子（彩/金/橙/蓝/绿 + 等级和）、总分、以及 3 首曲目各自的曲名、难度、单曲分数及判定统计（若仅展示单曲则返回 1 条）。

严格输出纯 JSON（禁止额外文字）：
{
  "isPhigrosResult": true,
  "mode": "course" | "normal",
  "playerName": "玩家昵称或null",
  "playerRks": 16.25,
  "courseTotalScore": 2954120,
  "courseBadge": "金48",
  "items": [
    {
      "order": 1,
      "song": "精确曲名",
      "difficulty": "EZ" | "HD" | "IN" | "AT",
      "level": 15,
      "score": 988420,
      "acc": 98.84,
      "perfect": 1120,
      "good": 22,
      "bad": 0,
      "miss": 2,
      "early": 10,
      "late": 12,
      "maxCombo": 1142,
      "confidence": 0.96
    }
  ],
  "notes": ""
}
如果这不是 Phigros 结算图（例如普通聊天截图、表情包、风景照等），请直接输出 {"isPhigrosResult": false, "items": []}。"""


def _norm_title(s: str) -> str:
    s = unicodedata.normalize("NFKC", str(s or "")).lower()
    s = re.sub(r"[’'`´]", "'", s)
    s = re.sub(r"[‐‑‒–—―]", "-", s)
    s = re.sub(r"[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+", "", s)
    return s


def calc_single_rks(acc01: float, constant: float) -> float:
    acc = max(0.0, min(1.0, float(acc01)))
    c = float(constant)
    if c <= 0 or acc < 0.70:
        return 0.0
    ratio = (acc * 100.0 - 55.0) / 45.0
    return round(ratio * ratio * c, 4)


def course_badge_tier(total_score: Optional[int]) -> Optional[str]:
    if total_score is None:
        return None
    if total_score >= 3000000:
        return "彩"
    if total_score >= 2940000:
        return "金"
    if total_score >= 2850000:
        return "橙"
    if total_score >= 2700000:
        return "蓝"
    if total_score >= 2460000:
        return "绿"
    return "未过线"


class PhigrosChartDB:
    def __init__(self, charts_json_path: Path):
        data = json.loads(charts_json_path.read_text(encoding="utf-8"))
        self.charts: List[Dict[str, Any]] = data.get("charts", [])
        self._indexed = [(_norm_title(c["song"]), c) for c in self.charts]

    def match(self, query: str, difficulty_hint: str = "", level_hint: Optional[int] = None) -> Optional[Dict[str, Any]]:
        q = _norm_title(query)
        if not q:
            return None
        diff = re.sub(r"[^A-Z]", "", str(difficulty_hint or "").upper())
        best = None
        best_score = 0.0

        for key, item in self._indexed:
            if not key:
                continue
            if q == key:
                sc = 1.0
            elif q in key and len(q) >= 4:
                sc = 0.88 + 0.1 * (len(q) / len(key))
            elif key in q and len(key) >= 4:
                sc = 0.86 + 0.1 * (len(key) / len(q))
            else:
                sc = difflib.SequenceMatcher(None, q, key).ratio()

            if sc < 0.45:
                continue
            if diff and diff in item["diffs"]:
                sc += 0.08
                if level_hint is not None and int(item["diffs"][diff]) == int(level_hint):
                    sc += 0.06
            if sc > best_score:
                best_score = sc
                best = item

        if not best or best_score < 0.52:
            return None

        chosen_diff = diff if diff in best["diffs"] else None
        if not chosen_diff and level_hint is not None:
            for d in ("AT", "IN", "HD", "EZ"):
                if d in best["diffs"] and int(best["diffs"][d]) == int(level_hint):
                    chosen_diff = d
                    break
        if not chosen_diff:
            chosen_diff = "IN" if "IN" in best["diffs"] else ("AT" if "AT" in best["diffs"] else next(iter(best["diffs"])))

        return {
            "songId": best["id"],
            "song": best["song"],
            "difficulty": chosen_diff,
            "constant": float(best["diffs"][chosen_diff]),
            "matchConfidence": round(min(1.0, best_score), 3),
        }


def cross_verify(mode: str, score: Optional[int], acc01: float, judgments: Dict[str, Any],
                 sibling_scores: Optional[List[int]] = None, course_total: Optional[int] = None) -> Tuple[bool, List[str]]:
    warnings: List[str] = []
    verified = False

    p, g, b, m = (judgments.get(k) for k in ("perfect", "good", "bad", "miss"))
    has_j = all(isinstance(x, (int, float)) and x >= 0 for x in (p, g, b, m)) and (p + g + b + m) > 0

    if mode == "course":
        if score is None or not (0 <= score <= 1000000):
            warnings.append(f"课题单曲分数异常: {score}")
        if has_j and score is not None:
            exp_acc = (p + 0.65 * g) / (p + g + b + m)
            diff_pct = abs(exp_acc - (score / 1000000.0)) * 100.0
            if diff_pct <= 0.12:
                verified = True
            else:
                warnings.append(f"课题判定反算偏差 {diff_pct:.2f}%")
        if sibling_scores and len(sibling_scores) == 3 and course_total is not None:
            if abs(sum(sibling_scores) - course_total) <= 2:
                verified = True
            else:
                warnings.append(f"三曲求和({sum(sibling_scores)})与总分({course_total})不符")
    else:
        if acc01 <= 0 or acc01 > 1.0:
            warnings.append("普通模式 ACC 缺失或越界")
        if has_j and acc01 > 0:
            exp_acc = (p + 0.65 * g) / (p + g + b + m)
            diff_pct = abs(exp_acc - acc01) * 100.0
            if diff_pct <= 0.08:
                verified = True
            else:
                warnings.append(f"ACC 与判定数偏差 {diff_pct:.2f}%")

    return verified, warnings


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


def recognize_image_via_vision(image_bytes: bytes, mime_type: str, vision_cfg: Dict[str, Any], db: PhigrosChartDB) -> Dict[str, Any]:
    api_key = (vision_cfg.get("api_key") or "").strip()
    if not api_key:
        raise RuntimeError("bridge/config.json 中未填写 vision_api.api_key")

    base_url = (vision_cfg.get("base_url") or "https://api.siliconflow.cn/v1").rstrip("/")
    model = vision_cfg.get("model") or "Qwen/Qwen2.5-VL-72B-Instruct"

    # Optionally shrink very large images if Pillow is installed
    try:
        from PIL import Image
        img = Image.open(io.BytesIO(image_bytes))
        if max(img.size) > 1600:
            img.thumbnail((1600, 1600))
            buf = io.BytesIO()
            img.convert("RGB").save(buf, format="JPEG", quality=90)
            image_bytes = buf.getvalue()
            mime_type = "image/jpeg"
    except Exception:
        pass

    b64 = base64.b64encode(image_bytes).decode("ascii")
    data_url = f"data:{mime_type};base64,{b64}"

    payload = {
        "model": model,
        "temperature": 0.05,
        "max_tokens": 1400,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": PHIGROS_VISION_PROMPT},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            }
        ],
    }

    req = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "reMRC-bridge/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        body = json.loads(resp.read().decode("utf-8"))

    content = body["choices"][0]["message"]["content"]
    raw = _extract_json(content)
    if not raw.get("isPhigrosResult"):
        return {"isPhigrosResult": False, "items": []}

    mode = "course" if raw.get("mode") == "course" else "normal"
    raw_items = raw.get("items") or []
    sibling_scores = [int(x["score"]) for x in raw_items if x.get("score") is not None] if mode == "course" else None
    course_total = raw.get("courseTotalScore")
    if mode == "course" and course_total is None and sibling_scores and len(sibling_scores) == 3:
        course_total = sum(sibling_scores)

    parsed_items = []
    for idx, it in enumerate(raw_items):
        matched = db.match(it.get("song", ""), it.get("difficulty", ""), it.get("level"))
        song = matched["song"] if matched else (it.get("song") or "未识别曲名")
        song_id = matched["songId"] if matched else None
        difficulty = matched["difficulty"] if matched else str(it.get("difficulty") or "IN").upper()
        constant = matched["constant"] if matched else float(it.get("level") or 15.0)

        score = int(round(float(it["score"]))) if it.get("score") is not None else None
        if mode == "course":
            acc01 = max(0.0, min(1.0, (score or 0) / 1000000.0))
        else:
            raw_acc = float(it.get("acc") or 0.0)
            acc01 = raw_acc / 100.0 if raw_acc > 1.0001 else raw_acc
            acc01 = max(0.0, min(1.0, acc01))

        single_rks = calc_single_rks(acc01, constant)
        judgments = {k: it.get(k) for k in ("perfect", "good", "bad", "miss", "early", "late", "maxCombo")}
        verified, v_warnings = cross_verify(mode, score, acc01, judgments, sibling_scores, course_total)

        parsed_items.append({
            "order": it.get("order") or (idx + 1),
            "songId": song_id,
            "song": song,
            "difficulty": difficulty,
            "constant": constant,
            "matchedFromDb": bool(matched),
            "score": score,
            "acc": round(acc01, 6),
            "singleRks": single_rks,
            "judgments": judgments,
            "confidence": float(it.get("confidence") or (0.85 if matched else 0.55)),
            "mathVerified": verified,
            "verifyWarnings": v_warnings,
        })

    badge = raw.get("courseBadge")
    if not badge and mode == "course" and course_total:
        tier = course_badge_tier(int(course_total))
        lv_sum = sum(int(x["constant"]) for x in parsed_items)
        badge = f"{tier}{lv_sum or ''}"

    return {
        "isPhigrosResult": bool(parsed_items),
        "mode": mode,
        "playerName": raw.get("playerName"),
        "playerRks": raw.get("playerRks"),
        "courseTotalScore": course_total,
        "courseBadge": badge,
        "items": parsed_items,
    }


def resolve_player(tournament: Dict[str, Any], sender_name: str = "", chat_name: str = "", in_game_name: str = "") -> Tuple[Optional[str], Optional[str]]:
    """Map WeChat sender nickname / group chat / Phigros in-game name -> (teamId, playerId)."""
    candidates = [x.strip().lower() for x in (sender_name, in_game_name) if x and x.strip()]
    teams = tournament.get("teams") or []

    # Exact alias / name match first
    for cand in candidates:
        for team in teams:
            for p in team.get("players") or []:
                aliases = [p.get("name", "")] + list(p.get("wechatAliases") or [])
                if any(cand == str(a).strip().lower() for a in aliases if a):
                    return team["id"], p["id"]

    # Substring match within the matching group chat (if chat_name matches team.groupChatName)
    for team in teams:
        if chat_name and team.get("groupChatName") and team["groupChatName"].strip().lower() == chat_name.strip().lower():
            for cand in candidates:
                for p in team.get("players") or []:
                    aliases = [p.get("name", "")] + list(p.get("wechatAliases") or [])
                    if any(cand in str(a).lower() or str(a).lower() in cand for a in aliases if a):
                        return team["id"], p["id"]

    return None, None


def build_tournament_entries(parsed: Dict[str, Any], tournament: Dict[str, Any],
                             sender_name: str, chat_name: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Validate parsed items against Re：幻律杯 rules and split into (verified_entries, pending_entries).
    """
    active_round = int((tournament.get("meta") or {}).get("activeRound") or 1)
    r_def = ROUND_DEFS.get(active_round)
    team_id, player_id = resolve_player(tournament, sender_name, chat_name, parsed.get("playerName") or "")

    pool = (tournament.get("roundPools") or {}).get(str(active_round)) or {}
    fixed_charts = pool.get("fixedCharts") or []
    min_diff = float(pool.get("selfPickMinDiff") or 16.1)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    verified_list: List[Dict[str, Any]] = []
    pending_list: List[Dict[str, Any]] = []

    existing_team_subs = [
        s for s in (tournament.get("submissions") or [])
        if s.get("status") == "verified" and int(s.get("round", 0)) == active_round and s.get("teamId") == team_id
    ]

    for idx, it in enumerate(parsed.get("items") or []):
        warnings = list(it.get("verifyWarnings") or [])
        if not r_def or r_def["sealed"]:
            warnings.append("当前轮次未开放")
        elif parsed["mode"] != r_def["mode"]:
            warnings.append(f"模式不匹配：R{active_round} 要求{r_def['modeCn']}，识别为{parsed['mode']}")

        if not team_id or not player_id:
            warnings.append(f"未匹配到注册选手（微信发送者={sender_name or '未知'}，游戏昵称={parsed.get('playerName') or '未知'}）")

        is_fixed = any(
            _norm_title(fc.get("song", "")) == _norm_title(it["song"]) and
            (not fc.get("difficulty") or fc["difficulty"].upper() == it["difficulty"].upper())
            for fc in fixed_charts
        )
        slot_type = "fixed" if is_fixed else "selfPick"
        if slot_type == "selfPick" and float(it["constant"]) < min_diff:
            warnings.append(f"自选曲定数 {it['constant']} 低于本轮下限 ≥{min_diff}")

        if team_id and player_id:
            dup = any(
                s.get("playerId") != player_id and _norm_title(s.get("song", "")) == _norm_title(it["song"])
                for s in existing_team_subs
            )
            if dup:
                warnings.append(f"组内重复曲目：{it['song']}")

        if not it.get("matchedFromDb"):
            warnings.append("曲名未精确命中官方 329 首定数库，请人工确认")

        entry = {
            "id": f"wx-{int(datetime.now().timestamp())}-{idx}",
            "round": active_round,
            "teamId": team_id or "unassigned",
            "playerId": player_id or "unassigned",
            "mode": parsed["mode"],
            "slotType": slot_type,
            "songId": it.get("songId"),
            "song": it["song"],
            "difficulty": it["difficulty"],
            "constant": it["constant"],
            "score": it["score"],
            "acc": it["acc"],
            "singleRks": it["singleRks"],
            "courseTotalScore": parsed.get("courseTotalScore") if parsed["mode"] == "course" else None,
            "courseBadge": parsed.get("courseBadge") if parsed["mode"] == "course" else None,
            "courseOrder": it.get("order") if parsed["mode"] == "course" else None,
            "judgments": it.get("judgments") or {},
            "mathVerified": bool(it.get("mathVerified")),
            "source": "wechat",
            "senderName": sender_name or parsed.get("playerName") or "微信用户",
            "chatSource": chat_name or "私聊",
            "submittedAt": now_iso,
            "status": "verified" if not warnings else "pending",
            "warnings": warnings,
        }

        if not warnings and float(it.get("confidence", 0)) >= 0.80:
            verified_list.append(entry)
        else:
            entry["status"] = "pending"
            pending_list.append(entry)

    return verified_list, pending_list


def guess_mime(path: Path) -> str:
    mt, _ = mimetypes.guess_type(str(path))
    return mt or "image/jpeg"
