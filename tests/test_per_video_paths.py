"""CLI output stays beside each video unless a caller sets output_dir."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from character_sheet.util import frames_dir_for, sheet_path_for


class PerVideoPaths(unittest.TestCase):
    def test_default_sheet_and_frames_live_in_the_video_folder(self) -> None:
        video = Path("downloads") / "作者甲" / "2026-11-20_你蝶来了_1234567890123456789" / (
            "2026-11-20_你蝶来了_1234567890123456789.mp4"
        )
        sheet = sheet_path_for(video)
        frames = frames_dir_for(video)
        self.assertEqual(sheet.parent, video.parent)
        self.assertEqual(sheet.name, f"{video.stem}_角色设定图.png")
        self.assertEqual(frames, video.parent / f"{video.stem}_frames")
        self.assertNotIn("角色设定图", sheet.parent.parts)

    def test_explicit_output_dir_is_opt_in(self) -> None:
        video = Path("clip.mp4")
        shared = Path("somewhere") / "out"
        self.assertEqual(sheet_path_for(video, shared), shared / "clip_角色设定图.png")
        self.assertEqual(frames_dir_for(video, shared), shared / "clip_frames")


if __name__ == "__main__":
    unittest.main()
