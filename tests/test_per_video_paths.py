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
        self.assertEqual(sheet.name, "1234567890123456789_角色设定图.png")
        self.assertEqual(frames, video.parent / "_frames")
        self.assertNotIn("角色设定图", sheet.parent.parts)

    def test_long_douyin_title_frames_stay_under_windows_max_path(self) -> None:
        stem = (
            "2026-10-25_姬子真好看，听说你也喜欢 (评论和姬子约会) #姬子  "
            "#崩坏星穹铁道  #月升之前与兽共舞 ck_@目玉冬枫_7700457008323804328"
        )
        video = (
            Path("D:/project/python/character-sheet/downloads/20261204")
            / "哎呀 迷路了 迷路了"
            / stem
            / f"{stem}.mp4"
        )
        raw = frames_dir_for(video) / "_raw" / "raw_16.jpg"
        self.assertEqual(raw.parent.parent.name, "_frames")
        self.assertNotIn("姬子", raw.parent.parent.name)
        self.assertLess(len(str(raw)), 240)

    def test_explicit_output_dir_is_opt_in(self) -> None:
        video = Path("clip.mp4")
        shared = Path("somewhere") / "out"
        self.assertEqual(sheet_path_for(video, shared), shared / "clip_角色设定图.png")
        self.assertEqual(frames_dir_for(video, shared), shared / "_frames")


if __name__ == "__main__":
    unittest.main()
