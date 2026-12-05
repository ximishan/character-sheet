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

function writeVideo(dir, name, contents) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

test("date layer is the download day in Asia/Shanghai, not the title date", () => {
  assert.equal(python.stampFromRecordedAt("2026-12-03T18:05:00"), "20261203");
  assert.equal(python.stampFromRecordedAt("2026-12-03T16:30:00Z"), "20261204");
  assert.equal(python.shanghaiStamp(new Date("2026-11-28T03:00:00Z")), "20261128");
  const fallback = python.fallbackOutputDir(new Date("2026-11-28T03:00:00Z"));
  assert.equal(fallback, path.join(python.downloadsRoot(), "20261128", "_未关联作品"));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-dl-"));
  const folder = "2026-11-21_遐蝶～_7713244509056084899";
  const videoName = `${folder}.mp4`;
  const video = writeVideo(path.join(root, "Serena", folder), videoName, "video");
  fs.writeFileSync(path.join(path.dirname(video), "picked_01.jpg"), "frame");
  const manifest = [
    {
      recorded_at: "2026-12-03T18:05:00",
      date: "2026-11-21",
      aweme_id: "7713244509056084899",
      file_paths: [`Serena/${folder}/${videoName}`],
    },
    {
      recorded_at: "2026-12-03T08:00:00+08:00",
      date: "2026-11-10",
      aweme_id: "1111111111111111111",
      file_paths: ["20261203/Serena/2026-11-10_她真好看_1111111111111111111/keep.mp4"],
    },
  ];
  fs.writeFileSync(
    path.join(root, "download_manifest.jsonl"),
    manifest.map((row) => JSON.stringify(row)).join("\n") + "\n"
  );

  const already = path.join(root, "20261203", "Serena", "2026-11-10_她真好看_1111111111111111111");
  writeVideo(already, "keep.mp4", "keep");

  const dupFolder = "2026-11-20_你蝶来了_1234567890123456789";
  const dupSrc = path.join(root, "张奇奇", dupFolder);
  const dupVideo = writeVideo(dupSrc, `${dupFolder}.mp4`, "dup-video");
  const downloadedAt = new Date("2026-12-02T02:00:00Z");
  fs.utimesSync(dupVideo, downloadedAt, downloadedAt);
  fs.utimesSync(dupSrc, downloadedAt, downloadedAt);
  fs.writeFileSync(path.join(dupSrc, "2026-11-20_你蝶来了_角色设定图.png"), "source-sheet");
  fs.writeFileSync(path.join(dupSrc, "2026-11-20_张奇奇_角色设定图.png"), "zhang-source");
  const dupDest = path.join(root, "20261202", "张奇奇", dupFolder);
  fs.mkdirSync(dupDest, { recursive: true });
  fs.writeFileSync(path.join(dupDest, "2026-11-20_你蝶来了_角色设定图.png"), "dest-sheet");
  fs.writeFileSync(path.join(dupDest, "2026-11-20_张奇奇_角色设定图.png"), "zhang-dest");
  fs.writeFileSync(path.join(root, "张奇奇", "2026-11-20_张奇奇_角色设定图.png"), "loose-sheet");

  const blockedFolder = "2026-11-21_锁住_2222222222222222222";
  const blockedVideo = writeVideo(path.join(root, "Bad", blockedFolder), `${blockedFolder}.mp4`, "locked");
  fs.utimesSync(blockedVideo, downloadedAt, downloadedAt);
  fs.mkdirSync(path.join(root, "20261202"), { recursive: true });
  fs.writeFileSync(path.join(root, "20261202", "Bad"), "not-a-directory");

  try {
    const dir = python.outputDirFor({ videoPath: video, downloadsRoot: root });
    const expected = path.join(root, "20261203", "Serena", folder);
    assert.equal(dir, path.resolve(expected));
    assert.equal(path.basename(dir), folder);
    assert.equal(path.basename(path.dirname(dir)), "Serena");
    assert.equal(path.basename(path.dirname(path.dirname(dir))), "20261203");
    assert.notEqual(path.basename(path.dirname(dir)), "20261121");
    assert.equal(fs.readFileSync(path.join(expected, videoName), "utf8"), "video");
    assert.equal(fs.readFileSync(path.join(expected, "picked_01.jpg"), "utf8"), "frame");
    assert.ok(!fs.existsSync(path.dirname(video)));
    assert.equal(fs.readFileSync(path.join(already, "keep.mp4"), "utf8"), "keep");
    assert.ok(!fs.existsSync(path.join(root, "20261203", "20261203")));

    python.migrateDownloadTree(root);
    assert.equal(fs.readFileSync(path.join(dupDest, `${dupFolder}.mp4`), "utf8"), "dup-video");
    assert.ok(fs.existsSync(path.join(dupSrc, `${dupFolder}.mp4`)));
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
    assert.ok(fs.existsSync(blockedVideo));

    const again = python.migrateDownloadTree(root);
    assert.equal(again.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a folder parked under the title date is moved to the download date", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-rehome-"));
  const folder = "2026-11-21_遐蝶～_7713244509056084899";
  const video = writeVideo(path.join(root, "Serena", "20261121", folder), `${folder}.mp4`, "video");
  fs.writeFileSync(
    path.join(root, "download_manifest.jsonl"),
    JSON.stringify({
      recorded_at: "2026-12-03T09:00:00+08:00",
      date: "2026-11-21",
      aweme_id: "7713244509056084899",
      file_paths: [`Serena/2026-11-21_遐蝶～_7713244509056084899/${folder}.mp4`],
    }) + "\n"
  );
  try {
    const moved = python.migrateDownloadTree(root);
    const dest = path.join(root, "20261203", "Serena", folder);
    assert.equal(moved.length, 1);
    assert.equal(fs.readFileSync(path.join(dest, path.basename(video)), "utf8"), "video");
    assert.ok(!fs.existsSync(path.dirname(video)));
    assert.equal(python.outputDirFor({ videoPath: path.join(dest, path.basename(video)), downloadsRoot: root }), path.resolve(dest));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("long Douyin titles keep sheet and dedup names under the Windows path budget", () => {
  const stem =
    "2026-10-25_姬子真好看，听说你也喜欢 (评论和姬子约会) #姬子  #崩坏星穹铁道  #月升之前与兽共舞 ck_@目玉冬枫_7700457008323804328";
  assert.equal(python.shortTitleFromVideo(`${stem}.mp4`), "2026-10-25_姬子真好看，听说你也喜欢");
  const dir = path.join(
    "D:\\project\\python\\character-sheet\\downloads\\20261204\\哎呀 迷路了 迷路了",
    stem
  );
  const sheet = python.fitLeafName(dir, `${python.shortTitleFromVideo(`${stem}.mp4`)}_角色设定图.png`);
  const dedup = python.fitLeafName(dir, `${python.shortTitleFromVideo(`${stem}.mp4`)}_封面_去重1.png`);
  assert.ok(path.join(dir, sheet).length <= 240);
  assert.ok(path.join(dir, dedup).length <= 240);
  assert.equal(python.shortTitleFromVideo("7700457008323804328.mp4"), "7700457008323804328");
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
