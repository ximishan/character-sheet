from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path


VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".avi"}
FRAMES_DIR_SUFFIX = "_frames"
SHEET_SUFFIX = "_角色设定图.png"
STATE_DIRNAME = ".state"


def configure_stdio() -> None:
    if sys.platform == "win32":
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def load_dotenv(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(path)


def read_json(path: Path, default):
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError:
        return default


def write_json(path: Path, data) -> None:
    atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def is_video(path: Path) -> bool:
    return path.is_file() and path.suffix.lower() in VIDEO_EXTS


def _leaf_stem(video: Path) -> str:
    """Short stable name. Repeating a long Douyin title blows past Windows MAX_PATH."""
    match = re.search(r"(\d{15,20})$", video.stem)
    if match:
        return match.group(1)
    return video.stem[:40] or "video"


def sheet_path_for(video: Path, output_dir: Path | None = None) -> Path:
    """Character sheet next to the video, unless ``output_dir`` overrides the folder."""
    folder = output_dir if output_dir else video.parent
    return folder / f"{_leaf_stem(video)}{SHEET_SUFFIX}"


def frames_dir_for(video: Path, output_dir: Path | None = None) -> Path:
    """Picked frames in ``{video folder}/_frames``, not a copy of the video title."""
    folder = output_dir if output_dir else video.parent
    return folder / "_frames"


def looks_like_internal_path(path: Path) -> bool:
    name = path.name
    if name.startswith("."):
        return True
    if name.endswith(FRAMES_DIR_SUFFIX) or name.endswith("_角色设定图.png"):
        return True
    if any(part.endswith(FRAMES_DIR_SUFFIX) or part == STATE_DIRNAME for part in path.parts):
        return True
    return False
