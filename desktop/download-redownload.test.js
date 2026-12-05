"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const python = require("./python");
const download = require("./download");

test("short links pick up the aweme id from the resolved url", () => {
  const id = "7714544820026445083";
  assert.equal(download.extractAwemeId("https://v.douyin.com/9_pMY7KNqmc/"), "");
  assert.equal(
    download.extractAwemeId("https://v.douyin.com/9_pMY7KNqmc/", [
      "Resolved short URL: https://www.douyin.com/video/7714544820026445083",
    ]),
    id
  );
  assert.equal(
    download.extractAwemeId("https://v.douyin.com/9_pMY7KNqmc/", [
      "Aweme 7714544820026445083 already exists locally, skipping",
    ]),
    id
  );
});

test("a later re-download does not move the older dated copy", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cs-redl-"));
  const id = "7714544820026445083";
  const author = "伊伊@";
  const oldDir = path.join(root, "20261202", author, id);
  fs.mkdirSync(oldDir, { recursive: true });
  const oldVideo = path.join(oldDir, `${id}.mp4`);
  fs.writeFileSync(oldVideo, "old-video");
  fs.writeFileSync(path.join(oldDir, `${id}_角色设定图.png`), "old-sheet");
  const oldTime = new Date("2026-12-02T03:00:00Z");
  fs.utimesSync(oldVideo, oldTime, oldTime);
  fs.utimesSync(oldDir, oldTime, oldTime);

  const freshDir = path.join(root, author, id);
  fs.mkdirSync(freshDir, { recursive: true });
  const freshVideo = path.join(freshDir, `${id}.mp4`);
  fs.writeFileSync(freshVideo, "new-video");
  const freshTime = new Date("2026-12-05T02:00:00Z");
  fs.utimesSync(freshVideo, freshTime, freshTime);
  fs.utimesSync(freshDir, freshTime, freshTime);

  fs.writeFileSync(
    path.join(root, "download_manifest.jsonl"),
    [
      JSON.stringify({
        recorded_at: "2026-12-02T11:00:00+08:00",
        date: "2026-11-21",
        aweme_id: id,
        file_paths: [`${author}/${id}/${id}.mp4`],
      }),
      JSON.stringify({
        recorded_at: "2026-12-05T10:00:00+08:00",
        date: "2026-11-21",
        aweme_id: id,
        file_paths: [`${author}/${id}/${id}.mp4`],
      }),
    ].join("\n") + "\n"
  );

  try {
    const moved = python.relocateVideoIntoDateLayer(freshVideo, root, { overwrite: true });
    assert.equal(moved, path.join(root, "20261205", author, id, `${id}.mp4`));
    assert.equal(fs.readFileSync(moved, "utf8"), "new-video");
    assert.equal(fs.readFileSync(oldVideo, "utf8"), "old-video");
    assert.equal(fs.readFileSync(path.join(oldDir, `${id}_角色设定图.png`), "utf8"), "old-sheet");
    const again = python.migrateDownloadTree(root);
    assert.equal(again.length, 0);
    assert.equal(fs.readFileSync(oldVideo, "utf8"), "old-video");
    assert.equal(fs.readFileSync(moved, "utf8"), "new-video");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
