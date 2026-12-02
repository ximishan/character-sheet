from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .config import Config
from .extract import extract_best_frames
from .generate import GenerateError, MissingApiKey, generate_character_sheet
from .util import frames_dir_for, sheet_path_for, write_json


@dataclass
class PipelineResult:
    video: Path
    frames: list[Path]
    frames_dir: Path
    sheet: Path | None
    error: str | None = None
    missing_api_key: bool = False

    @property
    def ok(self) -> bool:
        return self.sheet is not None and self.error is None


def process_video(
    video: Path,
    cfg: Config,
    *,
    extract_only: bool = False,
    keep_all_frames: bool = False,
    prompt: str | None = None,
) -> PipelineResult:
    video = video.resolve()
    if not video.is_file():
        raise FileNotFoundError(f"找不到视频：{video}")

    frames_dir = frames_dir_for(video, cfg.output_dir)
    sheet = sheet_path_for(video, cfg.output_dir)

    picked = extract_best_frames(
        video,
        frames_dir,
        ffmpeg=cfg.ffmpeg,
        ffprobe=cfg.ffprobe,
        frame_count=cfg.frame_count,
        pick_frames=cfg.pick_frames,
        start_ratio=cfg.start_ratio,
        end_ratio=cfg.end_ratio,
        keep_all=keep_all_frames,
    )
    frame_paths = [Path(item.path) for item in picked]

    if extract_only:
        return PipelineResult(video=video, frames=frame_paths, frames_dir=frames_dir, sheet=None)

    api_key = cfg.ark_api_key()
    if not api_key:
        return PipelineResult(
            video=video,
            frames=frame_paths,
            frames_dir=frames_dir,
            sheet=None,
            error=str(MissingApiKey()),
            missing_api_key=True,
        )

    ark = cfg.ark
    kwargs = {}
    if prompt:
        kwargs["prompt"] = prompt
    try:
        generate_character_sheet(
            frame_paths,
            sheet,
            api_key=api_key,
            model=ark.get("model") or "doubao-seedream-4-0-260415",
            base_url=ark.get("base_url") or "https://ark.cn-beijing.volces.com/api/v3/images/generations",
            size=ark.get("size") or "2048x1152",
            watermark=bool(ark.get("watermark", False)),
            timeout_seconds=int(ark.get("timeout_seconds") or 180),
            **kwargs,
        )
    except GenerateError as exc:
        return PipelineResult(
            video=video,
            frames=frame_paths,
            frames_dir=frames_dir,
            sheet=None,
            error=str(exc),
            missing_api_key=isinstance(exc, MissingApiKey),
        )

    summary = {
        "video": str(video),
        "sheet": str(sheet),
        "frames": [str(p) for p in frame_paths],
    }
    write_json(frames_dir / "result.json", summary)
    return PipelineResult(video=video, frames=frame_paths, frames_dir=frames_dir, sheet=sheet)


def format_result(result: PipelineResult) -> str:
    lines = [f"视频：{result.video}"]
    lines.append(f"参考帧：{len(result.frames)} 张 -> {result.frames_dir}")
    for path in result.frames:
        lines.append(f"  - {path.name}")
    if result.sheet:
        lines.append(f"角色设定图：{result.sheet}")
    elif result.error:
        lines.append(result.error)
    else:
        lines.append("已完成抽帧（未生成设定图）。")
    return "\n".join(lines)
