from __future__ import annotations

import os
from copy import deepcopy
from pathlib import Path

from .util import load_dotenv, read_json

DEFAULTS = {
    "watch_dir": "",
    "output_dir": None,
    "ffmpeg": "ffmpeg",
    "ffprobe": "ffprobe",
    "frame_count": 16,
    "pick_frames": 3,
    "start_ratio": 0.12,
    "end_ratio": 0.88,
    "poll_seconds": 3,
    "stable_seconds": 6,
    "ark": {
        "api_key_env": "ARK_API_KEY",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3/images/generations",
        "model": "doubao-seedream-4-0-260415",
        "size": "2048x1152",
        "watermark": False,
        "timeout_seconds": 180,
    },
}

DOUZY_DEFAULT_REL = Path("Downloads") / "小土豆"


def project_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _deep_merge(base: dict, override: dict) -> dict:
    out = deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out


def _guess_watch_dir() -> Path | None:
    env = os.environ.get("CHARACTER_SHEET_WATCH_DIR", "").strip()
    if env:
        return Path(env)

    home = Path.home()
    candidates = [
        home / "Downloads" / "小土豆",
        home / "Downloads",
    ]
    db = Path(os.environ.get("APPDATA", "")) / "Douzy" / "dy_downloader.db"
    if db.is_file():
        try:
            import sqlite3

            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
            rows = con.execute(
                "SELECT file_path FROM aweme WHERE file_path IS NOT NULL AND file_path != ''"
            ).fetchall()
            con.close()
            counts: dict[Path, int] = {}
            for (fp,) in rows:
                path = Path(fp)
                root = path if path.is_dir() else path.parent
                # Douzy stores a per-video folder; the watch root is its parent.
                watch_root = root.parent if root.parent.name else root
                if watch_root:
                    counts[watch_root] = counts.get(watch_root, 0) + 1
            if counts:
                return max(counts, key=counts.get)
        except Exception:
            pass

    for path in candidates:
        if path.is_dir():
            return path
    return None


class Config:
    def __init__(self, data: dict, path: Path | None = None):
        self.data = data
        self.path = path

    @property
    def watch_dir(self) -> Path | None:
        raw = (self.data.get("watch_dir") or "").strip()
        if raw:
            return Path(raw)
        return _guess_watch_dir()

    @property
    def output_dir(self) -> Path | None:
        raw = self.data.get("output_dir")
        if raw:
            return Path(str(raw))
        return None

    @property
    def ffmpeg(self) -> str:
        return str(self.data.get("ffmpeg") or "ffmpeg")

    @property
    def ffprobe(self) -> str:
        return str(self.data.get("ffprobe") or "ffprobe")

    @property
    def frame_count(self) -> int:
        return int(self.data.get("frame_count") or 16)

    @property
    def pick_frames(self) -> int:
        return int(self.data.get("pick_frames") or 3)

    @property
    def start_ratio(self) -> float:
        return float(self.data.get("start_ratio") or 0.12)

    @property
    def end_ratio(self) -> float:
        return float(self.data.get("end_ratio") or 0.88)

    @property
    def poll_seconds(self) -> float:
        return float(self.data.get("poll_seconds") or 3)

    @property
    def stable_seconds(self) -> float:
        return float(self.data.get("stable_seconds") or 6)

    @property
    def ark(self) -> dict:
        return self.data.get("ark") or {}

    def ark_api_key(self) -> str:
        env_name = self.ark.get("api_key_env") or "ARK_API_KEY"
        return (os.environ.get(env_name) or os.environ.get("ARK_API_KEY") or "").strip()

    def state_path(self) -> Path:
        return project_root() / ".state" / "processed.json"


def load_config(path: Path | None = None) -> Config:
    root = project_root()
    load_dotenv(root / ".env")
    cfg_path = path or (root / "config.json")
    data = deepcopy(DEFAULTS)
    example = root / "config.example.json"
    if example.is_file():
        data = _deep_merge(data, read_json(example, {}))
    if cfg_path.is_file():
        data = _deep_merge(data, read_json(cfg_path, {}))
    return Config(data, cfg_path if cfg_path.is_file() else None)
