"use strict";

const fs = require("fs");
const path = require("path");

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi"]);

function looksInternal(filePath) {
  const parts = filePath.split(/[\\/]/);
  return parts.some(
    (part) =>
      part.startsWith(".") ||
      part.endsWith("_frames") ||
      part.endsWith("_角色设定图.png") ||
      part === "角色设定图" ||
      part === ".state"
  );
}

function isVideo(filePath) {
  try {
    return fs.statSync(filePath).isFile() && VIDEO_EXTS.has(path.extname(filePath).toLowerCase());
  } catch (_) {
    return false;
  }
}

function discoverVideos(watchDir) {
  const found = [];
  if (!watchDir || !fs.existsSync(watchDir)) return found;
  for (const name of fs.readdirSync(watchDir)) {
    const full = path.join(watchDir, name);
    if (looksInternal(full)) continue;
    let stat;
    try {
      stat = fs.statSync(full);
    } catch (_) {
      continue;
    }
    if (stat.isFile() && isVideo(full)) {
      found.push(full);
      continue;
    }
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(full)) {
        const childPath = path.join(full, child);
        if (looksInternal(childPath)) continue;
        if (isVideo(childPath)) found.push(childPath);
      }
    }
  }
  return found.sort();
}

function fingerprint(filePath) {
  const stat = fs.statSync(filePath);
  return { path: filePath, size: stat.size, mtimeMs: stat.mtimeMs };
}

function loadState(statePath) {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch (_) {
    return { processed: {} };
  }
}

function saveState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function alreadyProcessed(state, filePath) {
  const rec = state.processed?.[filePath];
  if (!rec) return false;
  try {
    const fp = fingerprint(filePath);
    return rec.size === fp.size && Math.abs((rec.mtimeMs || 0) - fp.mtimeMs) < 500;
  } catch (_) {
    return false;
  }
}

function markProcessed(state, statePath, filePath, extra = {}) {
  const fp = fingerprint(filePath);
  state.processed = state.processed || {};
  state.processed[filePath] = { ...fp, ...extra, finishedAt: Date.now() };
  saveState(statePath, state);
}

function createWatcher({ watchDir, statePath, stableMs = 6000, pollMs = 3000, onReady, shouldSkip }) {
  const pending = new Map();
  let timer = null;
  const state = loadState(statePath);

  const tick = () => {
    let videos = [];
    try {
      videos = discoverVideos(watchDir);
    } catch (err) {
      console.warn("watch scan failed", err);
    }
    const seen = new Set();
    const now = Date.now();
    for (const video of videos) {
      seen.add(video);
      if (alreadyProcessed(state, video) || (shouldSkip && shouldSkip(video))) {
        pending.delete(video);
        continue;
      }
      let fp;
      try {
        fp = fingerprint(video);
      } catch (_) {
        continue;
      }
      const prev = pending.get(video);
      if (!prev || prev.size !== fp.size || Math.abs(prev.mtimeMs - fp.mtimeMs) > 200) {
        pending.set(video, { ...fp, lastChange: now });
        continue;
      }
      if (now - prev.lastChange < stableMs) continue;
      pending.delete(video);
      Promise.resolve(onReady(video)).catch((err) => console.warn("watch onReady", err));
    }
    for (const key of [...pending.keys()]) {
      if (!seen.has(key)) pending.delete(key);
    }
  };

  return {
    state,
    start() {
      if (timer) return;
      tick();
      timer = setInterval(tick, pollMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    mark(filePath, extra) {
      markProcessed(state, statePath, filePath, extra);
    },
    isProcessed(filePath) {
      return alreadyProcessed(state, filePath);
    },
  };
}

module.exports = {
  discoverVideos,
  createWatcher,
  loadState,
  markProcessed,
  alreadyProcessed,
};
