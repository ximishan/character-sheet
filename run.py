#!/usr/bin/env python3
"""从 Douzy 下载的视频提取人物帧，并生成白底正面+侧面角色设定图。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# Allow `python run.py` without installing the package.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from character_sheet.config import load_config
from character_sheet.pipeline import format_result, process_video
from character_sheet.util import configure_stdio
from character_sheet.watch import mark_processed, watch_folder


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="视频下载完成后，自动抽出人物清晰帧，并生成白底正面+侧面角色设定图。",
    )
    parser.add_argument("video", nargs="?", help="要处理的视频路径。与 --watch 二选一。")
    parser.add_argument("--watch", action="store_true", help="监听 Douzy 下载目录，下载完成后自动处理。")
    parser.add_argument("--dir", dest="watch_dir", help="覆盖监听目录。")
    parser.add_argument(
        "--output-dir",
        help="覆盖输出目录。默认写在每条视频自己的文件夹里；不要指到一个共用总目录。",
    )
    parser.add_argument("--extract-only", action="store_true", help="只抽帧，不调用生图接口。")
    parser.add_argument("--keep-all-frames", action="store_true", help="保留全部候选帧，不只保存入选帧。")
    parser.add_argument("--config", help="指定 config.json 路径。")
    parser.add_argument("--once", action="store_true", help="监听模式下只扫描一轮后退出（用于测试）。")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出结果，供桌面端调用。")
    return parser


def main(argv: list[str] | None = None) -> int:
    configure_stdio()
    args = build_parser().parse_args(argv)
    cfg = load_config(Path(args.config) if args.config else None)

    if args.watch_dir:
        cfg.data["watch_dir"] = args.watch_dir
    if args.output_dir:
        cfg.data["output_dir"] = args.output_dir

    if args.watch:
        watch_folder(
            cfg,
            extract_only=args.extract_only,
            keep_all_frames=args.keep_all_frames,
            once=args.once,
        )
        return 0

    if not args.video:
        build_parser().print_help()
        print("\n示例：")
        print(r'  python run.py "C:\Users\Administrator\Downloads\小土豆\某视频\某视频.mp4"')
        print("  python run.py --watch")
        print("  python run.py --extract-only 视频.mp4")
        return 2

    video = Path(args.video)
    try:
        result = process_video(
            video,
            cfg,
            extract_only=args.extract_only,
            keep_all_frames=args.keep_all_frames,
        )
    except Exception as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), flush=True)
            return 1
        raise

    try:
        from character_sheet.watch import _load_state

        state = _load_state(cfg.state_path())
        mark_processed(state, cfg.state_path(), result)
    except Exception:
        pass

    if args.json:
        print(
            json.dumps(
                {
                    "ok": bool(result.frames) and (result.sheet is not None or args.extract_only or result.missing_api_key),
                    "video": str(result.video),
                    "frames": [str(path) for path in result.frames],
                    "frames_dir": str(result.frames_dir),
                    "sheet": str(result.sheet) if result.sheet else None,
                    "error": result.error,
                    "missing_api_key": result.missing_api_key,
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
    else:
        print(format_result(result))
    if result.missing_api_key and not args.extract_only:
        return 3
    if result.error and not (args.extract_only and result.frames):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
