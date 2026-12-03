"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const python = require("./python");

function videoFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-out-"));
  const videoDir = path.join(root, "作者甲", "2026-11-20_你蝶来了_1234567890123456789");
  fs.mkdirSync(videoDir, { recursive: true });
  const videoPath = path.join(
    videoDir,
    "2026-11-20_你蝶来了 #话题_1234567890123456789.mp4"
  );
  return { root, videoDir, videoPath };
}

test("short title keeps date and title, drops hashtags and aweme id", () => {
  const name =
    "2026-11-10_她真好看 #崩坏星穹铁道 #月升之前与兽共舞#卡芙卡 #绝区零_7706434489400003875.mp4";
  assert.equal(python.shortTitleFromVideo(name), "2026-11-10_她真好看");
});

test("sheet and dedup names are written into the video directory", () => {
  const { root, videoDir, videoPath } = videoFixture();
  try {
    const legacySheet = path.join(
      python.projectRoot(),
      "downloads",
      "角色设定图",
      "2026-11-20_你蝶来了_角色设定图.png"
    );
    const sheet = python.sheetPathFor(videoPath);
    assert.equal(path.dirname(sheet), path.resolve(videoDir));
    assert.equal(path.basename(sheet), "2026-11-20_你蝶来了_角色设定图.png");
    const redirected = python.sheetDownloadPath(legacySheet, "ignored.png", videoPath);
    assert.equal(redirected, path.join(path.resolve(videoDir), path.basename(legacySheet)));

    const dir = python.outputDirFor({ videoPath, sheetPath: legacySheet });
    assert.equal(dir, path.resolve(videoDir));
    const title = python.shortTitleFromVideo(videoPath);
    for (const kind of ["封面", "人物"]) {
      for (let index = 1; index <= 3; index += 1) {
        const file = path.join(dir, `${title}_${kind}_去重${index}.png`);
        assert.equal(path.dirname(file), path.resolve(videoDir));
        assert.equal(path.basename(file), `2026-11-20_你蝶来了_${kind}_去重${index}.png`);
      }
    }
    assert.equal(path.dirname(sheet).includes(`${path.sep}角色设定图`), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a sheet that already sits beside a video selects that folder", () => {
  const { root, videoDir } = videoFixture();
  try {
    const sheet = path.join(videoDir, "2026-11-20_你蝶来了_角色设定图.png");
    assert.equal(python.outputDirFor({ sheetPath: sheet }), path.resolve(videoDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("no known video folder uses the unassigned fallback, not the old dump", () => {
  const downloads = path.join(python.projectRoot(), "downloads");
  const downloadsExisted = fs.existsSync(downloads);
  const fallback = python.fallbackOutputDir();
  const fallbackExisted = fs.existsSync(fallback);
  const legacyDir = path.join(downloads, "角色设定图");
  const legacyExisted = fs.existsSync(legacyDir);
  const legacySheet = path.join(legacyDir, "2026-11-20_你蝶来了_角色设定图.png");
  const legacyDedup = path.join(legacyDir, "去重", "你蝶来了_封面_去重1.png");
  try {
    assert.equal(python.outputDirFor({}), fallback);
    assert.equal(python.outputDirFor({ sheetPath: legacySheet }), fallback);
    assert.equal(python.outputDirFor({ videoPath: legacyDedup, sheetPath: legacySheet }), fallback);
    assert.equal(python.isLegacyCentralDump(path.dirname(legacySheet)), true);
    assert.equal(python.isLegacyCentralDump(path.dirname(legacyDedup)), true);

    const downloaded = python.sheetDownloadPath("", "豆包图片.png", "");
    assert.equal(path.dirname(downloaded), fallback);
    assert.match(path.basename(downloaded), /^豆包图片_\d+\.png$/);

    const redirected = python.sheetDownloadPath(legacySheet, "ignored.png", "");
    assert.equal(path.dirname(redirected), fallback);
    assert.equal(path.basename(redirected), "2026-11-20_你蝶来了_角色设定图.png");
    assert.equal(fs.existsSync(legacyDir), legacyExisted);
  } finally {
    if (!downloadsExisted) fs.rmSync(downloads, { recursive: true, force: true });
    else if (!fallbackExisted) {
      fs.rmSync(fallback, { recursive: true, force: true });
      const parent = path.dirname(fallback);
      if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    }
  }
});

test("an explicit sheet path outside the old dump is kept", () => {
  const { root, videoDir, videoPath } = videoFixture();
  try {
    const preferred = path.join(videoDir, "2026-11-20_你蝶来了_角色设定图.png");
    const dest = python.sheetDownloadPath(preferred, "other.png", videoPath);
    assert.equal(dest, preferred);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("downloads gain a YYYYMMDD layer and keep the per-video folder", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-dl-"));
  const folder = "2026-11-28_灭霸你是专业的#灭霸#灭建国#nct #boss #董思成_7713244509056084899";
  const videoName = `${folder}.mp4`;
  const video = path.join(root, "Serena", folder, videoName);
  fs.mkdirSync(path.dirname(video), { recursive: true });
  fs.writeFileSync(video, "video");
  fs.writeFileSync(path.join(path.dirname(video), "picked_01.jpg"), "frame");

  const already = path.join(root, "Serena", "20261110", "2026-11-10_她真好看_1111111111111111111");
  fs.mkdirSync(already, { recursive: true });
  fs.writeFileSync(path.join(already, "keep.mp4"), "keep");

  const dupFolder = "2026-11-20_你蝶来了_1234567890123456789";
  const dupSrc = path.join(root, "张奇奇", dupFolder);
  const dupDest = path.join(root, "张奇奇", "20261120", dupFolder);
  fs.mkdirSync(dupSrc, { recursive: true });
  fs.mkdirSync(dupDest, { recursive: true });
  fs.writeFileSync(path.join(dupSrc, "2026-11-20_你蝶来了_角色设定图.png"), "source-sheet");
  fs.writeFileSync(path.join(dupDest, "2026-11-20_你蝶来了_角色设定图.png"), "dest-sheet");
  fs.writeFileSync(path.join(dupSrc, "2026-11-20_张奇奇_角色设定图.png"), "zhang-source");
  fs.writeFileSync(path.join(dupDest, "2026-11-20_张奇奇_角色设定图.png"), "zhang-dest");
  fs.writeFileSync(path.join(root, "张奇奇", "2026-11-20_张奇奇_角色设定图.png"), "loose-sheet");

  try {
    const dir = python.outputDirFor({ videoPath: video, downloadsRoot: root });
    const expected = path.join(root, "Serena", "20261128", folder);
    assert.equal(dir, path.resolve(expected));
    assert.equal(path.basename(dir), folder);
    assert.notEqual(path.basename(path.dirname(dir)), "Serena");
    assert.equal(fs.readFileSync(path.join(expected, videoName), "utf8"), "video");
    assert.equal(fs.readFileSync(path.join(expected, "picked_01.jpg"), "utf8"), "frame");
    assert.ok(!fs.existsSync(path.dirname(video)));
    assert.equal(fs.readFileSync(path.join(already, "keep.mp4"), "utf8"), "keep");
    assert.ok(!fs.existsSync(path.join(root, "Serena", "20261110", "20261110")));

    const moved = python.migrateDownloadTree(root);
    assert.equal(moved.length, 0);
    assert.equal(
      fs.readFileSync(path.join(dupDest, "2026-11-20_你蝶来了_角色设定图.png"), "utf8"),
      "dest-sheet"
    );
    assert.equal(
      fs.readFileSync(path.join(dupSrc, "2026-11-20_你蝶来了_角色设定图.png"), "utf8"),
      "source-sheet"
    );
    assert.equal(
      fs.readFileSync(path.join(dupDest, "2026-11-20_张奇奇_角色设定图.png"), "utf8"),
      "zhang-dest"
    );
    assert.equal(
      fs.readFileSync(path.join(dupSrc, "2026-11-20_张奇奇_角色设定图.png"), "utf8"),
      "zhang-source"
    );
    assert.equal(
      fs.readFileSync(path.join(root, "张奇奇", "2026-11-20_张奇奇_角色设定图.png"), "utf8"),
      "loose-sheet"
    );

    const again = python.migrateDownloadTree(root);
    assert.equal(again.length, 0);
    assert.equal(python.compactDateFromName(folder), "20261128");
    const fallback = python.fallbackOutputDir(new Date(2026, 10, 28, 12));
    assert.equal(
      fallback,
      path.join(python.downloadsRoot(), "_未关联作品", "20261128")
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("desktop save and open-folder paths no longer use the shared sheet dump", () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  const dedupSrc = fs.readFileSync(path.join(__dirname, "jimeng-dedup.js"), "utf8");
  assert.match(mainSrc, /outputDirFor\(\{\s*videoPath: uiState\.videoPath,\s*sheetPath: uiState\.sheetPath,/);
  assert.match(dedupSrc, /outputDirFor\(\{ videoPath, sheetPath \}\)/);
  assert.match(dedupSrc, /dedupDir\(videoPath, sheetPath\)/);
  assert.doesNotMatch(mainSrc, /sheetDir\s*\(/);
  assert.doesNotMatch(dedupSrc, /sheetDir\s*\(/);
  assert.doesNotMatch(dedupSrc, /["']去重["']/);
  assert.doesNotMatch(mainSrc, /downloads\\角色设定图/);
});
