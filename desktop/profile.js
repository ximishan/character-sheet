"use strict";

const { spawn } = require("child_process");
const path = require("path");
const { projectRoot, resolvePython } = require("./python");
const { engineRoot, cookiesPath, extractDouyinUrl } = require("./download");

function workPageUrl(item) {
  const id = String((item && item.aweme_id) || "").trim();
  if (!/^\d{15,}$/.test(id)) return "";
  return item.type === "图文"
    ? `https://www.douyin.com/note/${id}`
    : `https://www.douyin.com/video/${id}`;
}

function filterWorks(items, options = {}) {
  const type = String(options.type || "全部");
  const keyword = String(options.keyword || "").trim().toLowerCase();
  const minLikes = Number(options.minLikes) || 0;
  return (items || []).filter((item) => {
    if (type && type !== "全部" && item.type !== type) return false;
    if (minLikes > 0 && Number(item.digg_count || 0) < minLikes) return false;
    if (keyword && !String(item.title || "").toLowerCase().includes(keyword)) return false;
    return true;
  });
}

function scanProfile(url, { onLog, limit = 0 } = {}) {
  const target = extractDouyinUrl(url);
  if (!target) {
    return Promise.reject(new Error("请粘贴抖音用户主页链接，或主页分享短链接。"));
  }
  return new Promise((resolve, reject) => {
    const python = resolvePython();
    const args = [];
    if (python === "py") args.push("-3");
    args.push(path.join(__dirname, "scan_profile.py"), "--url", target, "--cookies", cookiesPath());
    if (limit > 0) args.push("--limit", String(limit));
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
    let done = null;
    let error = "";
    const take = (chunk) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (!trimmed.startsWith("DYSCAN:")) {
          if (onLog) onLog(trimmed);
          continue;
        }
        let event;
        try {
          event = JSON.parse(trimmed.slice("DYSCAN:".length));
        } catch (_) {
          continue;
        }
        if (event.kind === "log" && onLog) onLog(String(event.payload || ""));
        if (event.kind === "status" && onLog) onLog(String(event.payload || ""));
        if (event.kind === "error") error = String(event.payload || "解析主页失败");
        if (event.kind === "done" && event.payload) done = event.payload;
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (done && Array.isArray(done.items) && done.items.length) {
        resolve({
          items: done.items,
          nickname: done.nickname || "",
          profileCount: done.profile_count || 0,
          secUid: done.sec_uid || "",
          url: target,
        });
        return;
      }
      reject(new Error(error || `解析主页失败（退出码 ${code}）`));
    });
  });
}

module.exports = {
  workPageUrl,
  filterWorks,
  scanProfile,
};
