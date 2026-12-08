"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { projectRoot, resolvePython, migrateDownloadTree, relocateVideoIntoDateLayer } = require("./python");

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
let activeChild = null;

function engineRoot() {
  return path.join(projectRoot(), "vendor", "douyin-downloader");
}

function downloadDir() {
  return path.join(projectRoot(), "downloads");
}

function cookiesPath() {
  // CLI "cookies: auto" looks for .cookies.json next to downloader/config.yml
  return path.join(projectRoot(), "downloader", ".cookies.json");
}

function legacyCookiesPath() {
  return path.join(projectRoot(), "downloader", "cookies.json");
}

function configPath() {
  return path.join(projectRoot(), "downloader", "config.yml");
}

function yamlEscape(value) {
  return `"${String(value).replace(/\\/g, "/").replace(/"/g, '\\"')}"`;
}

function ensureDownloaderConfig() {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.mkdirSync(downloadDir(), { recursive: true });
  const text = [
    "link: []",
    `path: ${yamlEscape(downloadDir())}`,
    "video: true",
    "music: false",
    "cover: false",
    "avatar: false",
    "json: false",
    "folderstyle: true",
    'filename_template: "{id}"',
    'folder_template: "{id}"',
    "force_redownload: true",
    "cookies: auto",
    "auto_cookie: true",
    "database: false",
    "video_quality: highest",
    "progress:",
    "  quiet_logs: false",
    "thread: 3",
    "retry_times: 3",
    "",
  ].join("\n");
  fs.writeFileSync(configPath(), text, "utf8");
  return configPath();
}

function readCookies() {
  for (const file of [cookiesPath(), legacyCookiesPath()]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object" && Object.keys(raw).length) return raw;
    } catch (_) {
      /* try next */
    }
  }
  return {};
}

function cookieStatus(cookies) {
  const map = cookies || readCookies();
  const hasCore = ["ttwid", "odin_tt", "passport_csrf_token"].every((key) => !!map[key]);
  const hasSession = !!(
    map.sessionid ||
    map.sessionid_ss ||
    map.sid_guard ||
    map.sid_tt ||
    map.sid_tt_ss
  );
  return {
    // Session cookie means the official page is actually logged in.
    // Core cookies help the downloader, but must not block a completed login.
    ok: hasSession,
    hasCore,
    hasSession,
    hasCookies: Object.keys(map).length > 0,
  };
}

function writeCookies(cookieMap) {
  fs.mkdirSync(path.dirname(cookiesPath()), { recursive: true });
  const clean = {};
  for (const [key, value] of Object.entries(cookieMap || {})) {
    if (key && value) clean[key] = String(value);
  }
  fs.writeFileSync(cookiesPath(), JSON.stringify(clean, null, 2), "utf8");
  return cookieStatus(clean);
}

function walkFiles(dir, exts, acc = []) {
  if (!dir || !fs.existsSync(dir)) return acc;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return acc;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      walkFiles(full, exts, acc);
      continue;
    }
    if (exts.has(path.extname(entry.name).toLowerCase())) {
      try {
        const stat = fs.statSync(full);
        acc.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size });
      } catch (_) {
        /* skip */
      }
    }
  }
  return acc;
}

function walkVideos(dir, acc = []) {
  return walkFiles(dir, VIDEO_EXTS, acc);
}

function walkImages(dir, acc = []) {
  return walkFiles(dir, IMAGE_EXTS, acc);
}

function abortDownload() {
  if (!activeChild) return;
  try {
    activeChild.kill();
  } catch (_) {
    /* already gone */
  }
}

function findNewVideo(before, after) {
  const prev = new Map(before.map((item) => [item.path, item]));
  const added = after.filter((item) => {
    const old = prev.get(item.path);
    return !old || item.size > old.size || item.mtimeMs > old.mtimeMs + 500;
  });
  added.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return added[0] || null;
}

function extractAwemeId(url, logs = []) {
  const blob = [url, ...(logs || [])].join("\n");
  const fromPath = blob.match(/\/(?:video|note|gallery)\/(\d{15,})/);
  if (fromPath) return fromPath[1];
  const fromLabel = blob.match(/(?:aweme(?:[_\s-]?id)?|video)\s*[:\s]+(\d{15,})/i);
  if (fromLabel) return fromLabel[1];
  const fromBare = blob.match(/\b(\d{19})\b/);
  return fromBare ? fromBare[1] : "";
}

function findExistingVideo(awemeId) {
  if (!awemeId) return null;
  const hits = walkVideos(downloadDir()).filter(
    (item) => item.size > 0 && item.path.includes(awemeId)
  );
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits[0] || null;
}

function alreadyHaveWork(logs) {
  return (logs || []).some((line) => /下载目录里已有该作品/.test(line));
}

function errorDetail(logs) {
  return (logs || [])
    .filter((line) => {
      if (/[│|]\s*Failed\s*[│|]/.test(line)) return false;
      if (/[│|]\s*Success Rate\s*[│|]/.test(line)) return false;
      if (/跳过\s*\/\s*失败原因/.test(line)) return false;
      return /error|fail|失败|无效|登录|invalid|unable|denied/i.test(line);
    })
    .slice(-3)
    .join("；");
}

const DOUYIN_URL_RE = /https?:\/\/(?:v\.)?(?:www\.)?(?:ies)?douyin\.com\/[^\s<>"']+/i;
const BARE_DOUYIN_URL_RE = /(?:^|\s)((?:v\.)?(?:www\.)?(?:ies)?douyin\.com\/[^\s<>"']+)/i;

function cleanExtractedUrl(url) {
  return String(url || "").replace(/[),.;:，。、\/]*$/, (tail) => (tail.includes("/") ? "/" : ""));
}

function extractDouyinUrl(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const direct = text.match(DOUYIN_URL_RE);
  if (direct) return cleanExtractedUrl(direct[0]);
  const bare = text.match(BARE_DOUYIN_URL_RE);
  if (bare) return cleanExtractedUrl("https://" + bare[1]);
  return "";
}

function looksLikeDouyinUrl(value) {
  return !!extractDouyinUrl(value);
}

function downloadUrl(url, { onLog } = {}) {
  return new Promise((resolve, reject) => {
    const target = extractDouyinUrl(url);
    if (!target) {
      return reject(new Error("请粘贴有效的抖音链接。分享口令里需要包含 v.douyin.com 或 douyin.com 地址。"));
    }
    const status = cookieStatus();
    if (!status.ok) {
      const err = new Error("还没有有效的抖音登录信息。请先点击「登录抖音」，在打开的官方页面登录后再保存。");
      err.code = "NEED_LOGIN";
      return reject(err);
    }

    ensureDownloaderConfig();
    try {
      migrateDownloadTree(downloadDir());
    } catch (_) {
      /* keep the download even if an older folder cannot be moved */
    }
    const before = walkVideos(downloadDir());
    const beforeImages = walkImages(downloadDir());
    const python = resolvePython();
    const args = [];
    if (python === "py") args.push("-3");
    args.push(
      path.join(engineRoot(), "run.py"),
      "-u",
      target,
      "-p",
      downloadDir(),
      "-c",
      configPath()
    );
    if (onLog) onLog(`解析后的链接：${target}`);

    activeChild = null;
    const child = spawn(python, args, {
      cwd: engineRoot(),
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        PYTHONPATH: engineRoot(),
      },
    });

    const logs = [];
    const emit = (chunk, stream) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        logs.push(trimmed);
        if (onLog) onLog(trimmed, stream);
      }
    };
    child.stdout.on("data", (chunk) => emit(chunk, "stdout"));
    child.stderr.on("data", (chunk) => emit(chunk, "stderr"));
    activeChild = child;
    child.on("error", (err) => {
      activeChild = null;
      reject(err);
    });
    child.on("close", (code) => {
      activeChild = null;
      const after = walkVideos(downloadDir());
      const freshImage = findNewVideo(beforeImages, walkImages(downloadDir()));
      const awemeId = extractAwemeId(target, logs);
      const fresh = findNewVideo(before, after);
      const video = fresh || findExistingVideo(awemeId);
      const detail = errorDetail(logs);
      if (code === 3) {
        const err = new Error(detail || "抖音登录已失效，请重新登录后再下载。");
        err.code = "NEED_LOGIN";
        return reject(err);
      }
      if (fresh && fresh.size > 0) {
        let videoPath = fresh.path;
        try {
          videoPath = relocateVideoIntoDateLayer(fresh.path, downloadDir(), { overwrite: true });
        } catch (_) {
          videoPath = fresh.path;
        }
        const hadCopy = !!(awemeId && before.some((item) => item.path.includes(awemeId)));
        if (hadCopy && onLog) onLog(`已重新下载到今天的目录：${videoPath}`);
        return resolve({ videoPath, exitCode: code, url: target, reused: false, redownloaded: hadCopy, gallery: false });
      }
      if (freshImage && freshImage.size > 0) {
        let imagePath = freshImage.path;
        try {
          imagePath = relocateVideoIntoDateLayer(freshImage.path, downloadDir(), { overwrite: true });
        } catch (_) {
          imagePath = freshImage.path;
        }
        if (onLog) onLog(`图文已下载：${imagePath}`);
        return resolve({
          videoPath: "",
          imagePath,
          gallery: true,
          exitCode: code,
          url: target,
          reused: false,
        });
      }
      if (video && video.size > 0 && alreadyHaveWork(logs)) {
        return reject(new Error("下载目录里已有该作品，但重新下载没有写入新文件。"));
      }
      if (code && code !== 0) {
        return reject(new Error(detail || `下载失败（退出码 ${code}）。请确认链接有效，且已登录抖音。`));
      }
      reject(new Error(detail || "下载结束，但没有找到新的视频文件。"));
    });
  });
}

module.exports = {
  engineRoot,
  downloadDir,
  cookiesPath,
  cookieStatus,
  writeCookies,
  readCookies,
  downloadUrl,
  looksLikeDouyinUrl,
  extractDouyinUrl,
  extractAwemeId,
  ensureDownloaderConfig,
  abortDownload,
};
