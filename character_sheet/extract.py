from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter, ImageStat


@dataclass
class FrameInfo:
    path: str
    timestamp: float
    score: float
    brightness: float
    sharpness: float
    picked: bool = False


class ExtractError(RuntimeError):
    pass


def _run(cmd: list[str], timeout: int = 120) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def probe_video(video: Path, ffprobe: str = "ffprobe") -> dict:
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video),
    ]
    proc = _run(cmd, timeout=60)
    if proc.returncode != 0:
        raise ExtractError(f"ffprobe 失败：{proc.stderr.strip() or proc.stdout.strip() or 'unknown error'}")
    data = json.loads(proc.stdout or "{}")
    duration = 0.0
    width = height = 0
    for stream in data.get("streams") or []:
        if stream.get("codec_type") == "video":
            width = int(stream.get("width") or 0)
            height = int(stream.get("height") or 0)
            if stream.get("duration"):
                try:
                    duration = float(stream["duration"])
                except (TypeError, ValueError):
                    pass
            break
    fmt = data.get("format") or {}
    if not duration and fmt.get("duration"):
        try:
            duration = float(fmt["duration"])
        except (TypeError, ValueError):
            duration = 0.0
    if duration <= 0:
        raise ExtractError("无法读取视频时长")
    return {"duration": duration, "width": width, "height": height}


def _sample_times(duration: float, count: int, start_ratio: float, end_ratio: float) -> list[float]:
    start = max(0.0, duration * start_ratio)
    end = min(duration, duration * end_ratio)
    if end <= start:
        start, end = 0.0, duration
    if count <= 1:
        return [round((start + end) / 2, 3)]
    # Leave a tiny margin so we don't land on the last frame / EOF.
    end = min(end, max(start, duration - 0.05))
    step = (end - start) / (count - 1)
    return [round(start + i * step, 3) for i in range(count)]


def crop_letterbox(image: Image.Image, threshold: int = 18) -> Image.Image:
    """Crop nearly-black bars around the frame (letterbox / pillarbox / phone UI margins)."""
    rgb = image.convert("RGB")
    bg = Image.new("RGB", rgb.size, (0, 0, 0))
    diff = ImageChops.difference(rgb, bg)
    # Treat very dark pixels as the bar.
    mask = diff.point(lambda p, t=threshold: 255 if p > t else 0)
    bbox = mask.getbbox()
    if not bbox:
        return image
    left, top, right, bottom = bbox
    # Keep a 1px pad, and only crop if bars are meaningful.
    pad = 1
    left = max(0, left - pad)
    top = max(0, top - pad)
    right = min(rgb.width, right + pad)
    bottom = min(rgb.height, bottom + pad)
    cropped_w, cropped_h = right - left, bottom - top
    if cropped_w < rgb.width * 0.5 or cropped_h < rgb.height * 0.5:
        return image
    if (rgb.width - cropped_w) < 4 and (rgb.height - cropped_h) < 4:
        return image
    return image.crop((left, top, right, bottom))


def score_image(image: Image.Image) -> tuple[float, float, float]:
    """Return (score, brightness, sharpness). Higher score is better."""
    gray = image.convert("L")
    hist = gray.histogram()
    pixels = sum(hist) or 1
    brightness = sum(i * c for i, c in enumerate(hist)) / pixels
    edges = gray.filter(ImageFilter.FIND_EDGES)
    sharpness = float(ImageStat.Stat(edges).mean[0])

    if brightness < 12 or brightness > 248:
        return -1.0, brightness, sharpness
    # Mid-tone frames are slightly preferred; sharpness is the main signal.
    mid = 1.0 - abs(brightness - 128.0) / 128.0 * 0.25
    score = sharpness * mid
    return score, brightness, sharpness


def _extract_one_frame(video: Path, timestamp: float, dest: Path, ffmpeg: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    # Input seek is faster and accurate enough for candidate stills.
    cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{timestamp:.3f}",
        "-i",
        str(video),
        "-frames:v",
        "1",
        "-q:v",
        "2",
        str(dest),
    ]
    proc = _run(cmd, timeout=60)
    if proc.returncode != 0 or not dest.is_file() or dest.stat().st_size == 0:
        raise ExtractError(f"抽帧失败 @ {timestamp:.3f}s：{(proc.stderr or proc.stdout).strip()[-400:]}")


def extract_best_frames(
    video: Path,
    out_dir: Path,
    *,
    ffmpeg: str = "ffmpeg",
    ffprobe: str = "ffprobe",
    frame_count: int = 16,
    pick_frames: int = 3,
    start_ratio: float = 0.12,
    end_ratio: float = 0.88,
    keep_all: bool = False,
) -> list[FrameInfo]:
    if shutil.which(ffmpeg) is None and not Path(ffmpeg).exists():
        raise ExtractError(f"找不到 FFmpeg：{ffmpeg}")
    if shutil.which(ffprobe) is None and not Path(ffprobe).exists():
        raise ExtractError(f"找不到 ffprobe：{ffprobe}")

    info = probe_video(video, ffprobe=ffprobe)
    times = _sample_times(info["duration"], frame_count, start_ratio, end_ratio)
    out_dir.mkdir(parents=True, exist_ok=True)

    candidates: list[FrameInfo] = []
    raw_dir = out_dir / "_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    for index, ts in enumerate(times, start=1):
        raw_path = raw_dir / f"raw_{index:02d}.jpg"
        try:
            _extract_one_frame(video, ts, raw_path, ffmpeg)
        except ExtractError:
            continue
        with Image.open(raw_path) as im:
            im = im.convert("RGB")
            cropped = crop_letterbox(im)
            score, brightness, sharpness = score_image(cropped)
            work_path = raw_dir / f"cand_{index:02d}.jpg"
            cropped.save(work_path, quality=92, optimize=True)
        candidates.append(
            FrameInfo(
                path=str(work_path),
                timestamp=ts,
                score=score,
                brightness=brightness,
                sharpness=sharpness,
            )
        )

    if not candidates:
        raise ExtractError("没有成功抽出可用帧")

    ranked = sorted(candidates, key=lambda f: f.score, reverse=True)
    picked_n = max(1, min(pick_frames, len(ranked)))
    # Prefer temporal spread among the top half, so we don't send 3 near-identical frames.
    chosen = _spread_picks(ranked, picked_n)
    chosen_set = {id(item) for item in chosen}

    picked: list[FrameInfo] = []
    for item in candidates:
        item.picked = id(item) in chosen_set
        if item.picked:
            dest = out_dir / f"picked_{len(picked)+1:02d}.jpg"
            Image.open(item.path).convert("RGB").save(dest, quality=95, optimize=True)
            item.path = str(dest)
            picked.append(item)

    manifest = {
        "video": str(video),
        "duration": info["duration"],
        "size": [info["width"], info["height"]],
        "frames": [asdict(item) for item in candidates],
        "picked": [asdict(item) for item in picked],
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if not keep_all and raw_dir.exists():
        shutil.rmtree(raw_dir, ignore_errors=True)

    return picked


def _spread_picks(ranked: list[FrameInfo], n: int) -> list[FrameInfo]:
    if n >= len(ranked):
        return list(ranked)
    pool = [item for item in ranked if item.score >= 0] or ranked
    selected: list[FrameInfo] = [pool[0]]
    for item in pool[1:]:
        if len(selected) >= n:
            break
        if all(abs(item.timestamp - s.timestamp) >= 0.4 for s in selected):
            selected.append(item)
    if len(selected) < n:
        for item in pool:
            if item not in selected:
                selected.append(item)
            if len(selected) >= n:
                break
    return selected
