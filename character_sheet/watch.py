from __future__ import annotations

import time
from dataclasses import dataclass
from pathlib import Path

from .config import Config
from .pipeline import PipelineResult, format_result, process_video
from .util import is_video, looks_like_internal_path, read_json, write_json


@dataclass
class WatchItem:
    path: Path
    size: int
    mtime: float
    first_seen: float
    last_change: float


def _fingerprint(path: Path) -> dict:
    stat = path.stat()
    return {"path": str(path.resolve()), "size": stat.st_size, "mtime": stat.st_mtime}


def _load_state(path: Path) -> dict:
    data = read_json(path, {"processed": {}})
    if "processed" not in data:
        data["processed"] = {}
    return data


def already_processed(state: dict, path: Path) -> bool:
    rec = state.get("processed", {}).get(str(path.resolve()))
    if not rec:
        return False
    try:
        fp = _fingerprint(path)
    except OSError:
        return False
    return rec.get("size") == fp["size"] and abs(float(rec.get("mtime") or 0) - fp["mtime"]) < 0.5


def mark_processed(state: dict, state_path: Path, result: PipelineResult) -> None:
    fp = _fingerprint(result.video)
    state.setdefault("processed", {})[str(result.video.resolve())] = {
        **fp,
        "sheet": str(result.sheet) if result.sheet else None,
        "frames_dir": str(result.frames_dir),
        "ok": result.ok,
        "error": result.error,
        "finished_at": time.time(),
    }
    write_json(state_path, state)


def discover_videos(watch_dir: Path) -> list[Path]:
    found: list[Path] = []
    if not watch_dir.is_dir():
        return found
    # Douzy writes one folder per video, with the mp4 inside. Also accept loose files.
    for path in watch_dir.iterdir():
        if looks_like_internal_path(path):
            continue
        if is_video(path):
            found.append(path)
            continue
        if path.is_dir():
            for child in path.iterdir():
                if looks_like_internal_path(child):
                    continue
                if is_video(child):
                    found.append(child)
    return sorted(found, key=lambda p: p.stat().st_mtime if p.exists() else 0)


def watch_folder(
    cfg: Config,
    *,
    extract_only: bool = False,
    keep_all_frames: bool = False,
    once: bool = False,
) -> None:
    watch_dir = cfg.watch_dir
    if not watch_dir:
        raise SystemExit("没有可用的监听目录。请在 config.json 里设置 watch_dir，或设置环境变量 CHARACTER_SHEET_WATCH_DIR。")
    watch_dir.mkdir(parents=True, exist_ok=True)
    state_path = cfg.state_path()
    state = _load_state(state_path)
    pending: dict[Path, WatchItem] = {}

    print(f"监听目录：{watch_dir}")
    print(f"输出位置：{'视频同目录' if not cfg.output_dir else cfg.output_dir}")
    if extract_only:
        print("当前为仅抽帧模式，不会调用生图接口。")
    elif not cfg.ark_api_key():
        print("尚未配置 ARK_API_KEY，发现新视频时会先抽帧并提示如何补密钥。")

    while True:
        now = time.time()
        try:
            videos = discover_videos(watch_dir)
        except OSError as exc:
            print(f"扫描目录失败：{exc}")
            videos = []

        seen = set()
        for video in videos:
            seen.add(video)
            if already_processed(state, video):
                pending.pop(video, None)
                continue
            try:
                stat = video.stat()
            except OSError:
                continue
            item = pending.get(video)
            if item is None or item.size != stat.st_size or abs(item.mtime - stat.st_mtime) > 0.2:
                pending[video] = WatchItem(
                    path=video,
                    size=stat.st_size,
                    mtime=stat.st_mtime,
                    first_seen=item.first_seen if item else now,
                    last_change=now,
                )
                continue
            if now - item.last_change < cfg.stable_seconds:
                continue
            # File size has been stable long enough; process it.
            pending.pop(video, None)
            print(f"\n发现已完成下载的视频：{video}")
            try:
                result = process_video(
                    video,
                    cfg,
                    extract_only=extract_only,
                    keep_all_frames=keep_all_frames,
                )
            except Exception as exc:
                print(f"处理失败：{exc}")
                continue
            mark_processed(state, state_path, result)
            print(format_result(result))

        for stale in [path for path in pending if path not in seen]:
            pending.pop(stale, None)

        if once:
            return
        time.sleep(cfg.poll_seconds)
