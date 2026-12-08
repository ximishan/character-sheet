"""List works on a Douyin homepage without downloading them.

Uses the vendored douyin-downloader API client and this app's cookie file.
Prints progress lines prefixed with DYSCAN: for the desktop app.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
UPSTREAM = ROOT / "vendor" / "douyin-downloader"
if str(UPSTREAM) not in sys.path:
    sys.path.insert(0, str(UPSTREAM))

from control.rate_limiter import RateLimiter  # noqa: E402
from core.api_client import DouyinAPIClient  # noqa: E402
from utils.validators import is_short_url, normalize_short_url  # noqa: E402

PAGE_SIZE = 18
PAGE_TIMEOUT_SECONDS = 45


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def emit(kind: str, payload: Any) -> None:
    print("DYSCAN:" + json.dumps({"kind": kind, "payload": payload}, ensure_ascii=False), flush=True)


def load_cookies(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    return {str(key): str(value) for key, value in raw.items() if key and value}


def sec_uid_from_url(url: str) -> str:
    parsed = urlparse((url or "").strip())
    query = parse_qs(parsed.query)
    for key in ("sec_uid", "sec_user_id"):
        values = query.get(key) or []
        if values and str(values[0]).strip():
            return str(values[0]).strip()
    parts = [part for part in parsed.path.split("/") if part]
    for index, part in enumerate(parts):
        if part == "user" and index + 1 < len(parts):
            return parts[index + 1]
    return ""


def canonical_profile_url(sec_uid: str) -> str:
    return f"https://www.douyin.com/user/{sec_uid}"


def normalize_aweme(raw: dict, target_sec_uid: str) -> dict | None:
    aweme_id = str(raw.get("aweme_id") or raw.get("id") or "").strip()
    if not aweme_id:
        return None
    author = raw.get("author") or {}
    author_sec_uid = str(author.get("sec_uid") or "").strip()
    if target_sec_uid and target_sec_uid != "self" and author_sec_uid and author_sec_uid != target_sec_uid:
        return None
    desc = str(raw.get("desc") or "").strip().replace("\n", " ")
    images = raw.get("images") or []
    aweme_type = raw.get("aweme_type")
    is_gallery = bool(images) or aweme_type in {2, 68, 150}
    stats = raw.get("statistics") or {}
    return {
        "aweme_id": aweme_id,
        "type": "图文" if is_gallery else "视频",
        "title": desc or "（无标题）",
        "author": str(author.get("nickname") or ""),
        "author_sec_uid": author_sec_uid,
        "create_time": int(raw.get("create_time") or 0),
        "digg_count": int(stats.get("digg_count") or 0),
        "comment_count": int(stats.get("comment_count") or 0),
        "share_count": int(stats.get("share_count") or 0),
        "image_count": len(images) if isinstance(images, list) else 0,
    }


def _to_int(value: Any, default: int = 0) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return default


async def resolve_profile_url(url: str, cookies: dict[str, str]) -> tuple[str, str]:
    candidate = (url or "").strip()
    if is_short_url(candidate):
        emit("status", "正在解析抖音分享短链接…")
        async with DouyinAPIClient(cookies) as api_client:
            resolved = await api_client.resolve_short_url(normalize_short_url(candidate))
        if not resolved:
            raise RuntimeError("抖音分享短链接解析失败，请确认链接仍然有效。")
        emit("log", f"短链接已展开：{resolved}")
    else:
        resolved = candidate
    sec_uid = sec_uid_from_url(resolved)
    if not sec_uid:
        raise RuntimeError("这个链接没有识别出用户主页。请粘贴用户主页分享链接。")
    canonical = canonical_profile_url(sec_uid)
    if canonical != resolved:
        emit("log", f"标准主页地址：{canonical}")
    return canonical, sec_uid


async def collect_via_api(sec_uid: str, cookies: dict[str, str], limit: int) -> tuple[dict[str, dict], str, int]:
    items: dict[str, dict] = {}
    cursor = 0
    page_number = 0
    nickname = ""
    profile_count = 0
    rate_limiter = RateLimiter(max_per_second=2)
    emit("status", "正在通过抖音作品接口分页抓取…")
    async with DouyinAPIClient(cookies) as api_client:
        try:
            await rate_limiter.acquire()
            user_info = await asyncio.wait_for(api_client.get_user_info(sec_uid), timeout=PAGE_TIMEOUT_SECONDS)
            if isinstance(user_info, dict):
                profile_count = _to_int(user_info.get("aweme_count"))
                nickname = str(user_info.get("nickname") or "").strip()
                if nickname:
                    emit("log", f"用户昵称：{nickname}")
                if profile_count > 0:
                    emit("log", f"主页公开作品数：{profile_count}")
        except Exception as exc:
            emit("log", f"读取用户资料失败，将继续尝试作品分页：{exc}")

        while True:
            page_number += 1
            request_cursor = cursor
            emit("status", f"正在请求第 {page_number} 页，已抓取 {len(items)} 条…")
            try:
                await rate_limiter.acquire()
                page_data = await asyncio.wait_for(
                    api_client.get_user_post(sec_uid, request_cursor, PAGE_SIZE),
                    timeout=PAGE_TIMEOUT_SECONDS,
                )
            except Exception as exc:
                emit("log", f"第 {page_number} 页请求失败：{exc}")
                break
            if not isinstance(page_data, dict):
                emit("log", f"第 {page_number} 页没有返回有效数据。")
                break
            raw_list = page_data.get("items") or page_data.get("aweme_list") or []
            if not isinstance(raw_list, list):
                raw_list = []
            has_more = bool(page_data.get("has_more", False))
            next_cursor = _to_int(page_data.get("max_cursor") or page_data.get("cursor"))
            emit("log", f"第 {page_number} 页：返回 {len(raw_list)} 条，has_more={has_more}")
            if not raw_list:
                break
            for raw in raw_list:
                if not isinstance(raw, dict):
                    continue
                item = normalize_aweme(raw, sec_uid)
                if item:
                    if not item["author"] and nickname:
                        item["author"] = nickname
                    items[item["aweme_id"]] = item
            emit("progress", {"count": len(items), "message": f"已解析 {len(items)} 条作品"})
            if limit > 0 and len(items) >= limit:
                break
            if not has_more or next_cursor == request_cursor:
                break
            cursor = next_cursor
    return items, nickname, profile_count


async def scan(url: str, cookies_path: Path, limit: int) -> int:
    cookies = load_cookies(cookies_path)
    if not cookies:
        raise RuntimeError("还没有抖音登录信息。请先在应用里登录抖音。")
    _profile_url, sec_uid = await resolve_profile_url(url, cookies)
    emit("log", f"用户 sec_uid：{sec_uid}")
    items, nickname, profile_count = await collect_via_api(sec_uid, cookies, limit)
    result = list(items.values())
    result.sort(key=lambda item: item.get("create_time", 0), reverse=True)
    if limit > 0:
        result = result[:limit]
    if not result:
        raise RuntimeError("没有解析到作品。请确认这是用户主页链接，且抖音登录仍然有效。")
    emit("done", {"items": result, "nickname": nickname, "profile_count": profile_count, "sec_uid": sec_uid})
    if profile_count > 0:
        emit("status", f"解析完成，共 {len(result)} 条作品（主页显示约 {profile_count} 条）")
    else:
        emit("status", f"解析完成，共 {len(result)} 条作品")
    return 0


def main() -> int:
    configure_stdio()
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True)
    parser.add_argument("--cookies", required=True)
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()
    try:
        return asyncio.run(scan(args.url, Path(args.cookies), max(0, args.limit)))
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        emit("error", str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
