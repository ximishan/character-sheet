"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

function projectRoot() {
  return path.resolve(__dirname, "..");
}

function resolvePython() {
  const root = projectRoot();
  const candidates = [
    path.join(root, ".venv", "Scripts", "python.exe"),
    path.join(root, ".venv", "bin", "python"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "py" : "python3";
}

function loadProjectConfig() {
  const root = projectRoot();
  const files = [path.join(root, "config.example.json"), path.join(root, "config.json")];
  let data = {};
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    try {
      Object.assign(data, JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (err) {
      console.warn("config parse failed", file, err);
    }
  }
  return data;
}

function extractFrames(videoPath, options = {}) {
  const root = projectRoot();
  const python = resolvePython();
  const args = [];
  if (python === "py") args.push("-3");
  args.push(path.join(root, "run.py"), "--extract-only", "--json", videoPath);
  if (options.outputDir) args.push("--output-dir", options.outputDir);
  if (options.config) args.push("--config", options.config);

  return new Promise((resolve, reject) => {
    const child = spawn(python, args, {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      const trimmed = stdout.trim();
      const start = trimmed.lastIndexOf("{");
      const jsonText = start >= 0 ? trimmed.slice(start) : "";
      let data = null;
      if (jsonText) {
        try {
          data = JSON.parse(jsonText);
        } catch (err) {
          return reject(new Error(`抽帧结果无法解析：${err.message}\n${trimmed || stderr}`));
        }
      }
      if (!data) {
        return reject(new Error(stderr.trim() || trimmed || `抽帧失败（退出码 ${code}）`));
      }
      if (!data.ok && !data.frames?.length) {
        return reject(new Error(data.error || stderr.trim() || "抽帧失败"));
      }
      if (data.frames_dir && fs.existsSync(path.join(data.frames_dir, "manifest.json"))) {
        try {
          data.manifest = JSON.parse(fs.readFileSync(path.join(data.frames_dir, "manifest.json"), "utf8"));
        } catch (_) {
          /* optional */
        }
      }
      resolve(data);
    });
  });
}

function rankedFrames(extractResult) {
  const picked = extractResult?.manifest?.picked;
  if (Array.isArray(picked) && picked.length) {
    return [...picked].sort((a, b) => (b.score || 0) - (a.score || 0)).map((item) => item.path);
  }
  return extractResult?.frames || [];
}

// New sheets and dedup PNGs go in the video's own folder.
// downloads/角色设定图 (and its 去重 child) is the old shared dump and is not used.
const LEGACY_SHEET_DIR_NAME = "角色设定图";
const UNASSIGNED_DIR_NAME = "_未关联作品";

function legacySheetDumpDir() {
  return path.join(projectRoot(), "downloads", LEGACY_SHEET_DIR_NAME);
}

function isLegacyCentralDump(dir) {
  if (!dir) return false;
  const resolved = path.resolve(dir);
  const legacy = path.resolve(legacySheetDumpDir());
  return resolved === legacy || resolved === path.resolve(legacy, "去重");
}

function directoryOfFile(filePath) {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const resolved = path.resolve(raw);
  const dir = path.dirname(resolved);
  if (!dir || dir === resolved) return "";
  return dir;
}

const DATE_LAYER_RE = /^(\d{4})(\d{2})(\d{2})$/;
const VIDEO_FOLDER_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:_|$)/;

function downloadsRoot() {
  return path.join(projectRoot(), "downloads");
}

function todayStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function isDateLayerName(name) {
  const match = DATE_LAYER_RE.exec(String(name || ""));
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function compactDateFromName(name) {
  const match = VIDEO_FOLDER_DATE_RE.exec(String(name || ""));
  if (!match) return "";
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${match[1]}${match[2]}${match[3]}`;
}

function isInsideRoot(filePath, root) {
  const rel = path.relative(path.resolve(root), path.resolve(filePath));
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// Move a directory. Never delete a file that already exists at the destination,
// so duplicate 设定图 (including 你蝶来了 / 张奇奇) are kept.
function moveEntryNoDelete(src, dest) {
  if (!fs.existsSync(src)) return;
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(src, dest);
    return;
  }
  const srcStat = fs.statSync(src);
  const destStat = fs.statSync(dest);
  if (srcStat.isDirectory() && destStat.isDirectory()) {
    for (const name of fs.readdirSync(src)) {
      moveEntryNoDelete(path.join(src, name), path.join(dest, name));
    }
    if (fs.existsSync(src) && fs.readdirSync(src).length === 0) fs.rmdirSync(src);
  }
}

function relocateDirectory(videoFolder) {
  const resolved = path.resolve(videoFolder);
  if (!fs.existsSync(resolved)) return resolved;
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (_) {
    return resolved;
  }
  if (!stat.isDirectory()) return resolved;
  const name = path.basename(resolved);
  const parent = path.dirname(resolved);
  if (isDateLayerName(path.basename(parent))) return resolved;
  const ymd = compactDateFromName(name);
  if (!ymd) return resolved;
  const dest = path.join(parent, ymd, name);
  if (path.resolve(dest) === resolved) return resolved;
  moveEntryNoDelete(resolved, dest);
  return fs.existsSync(dest) ? dest : resolved;
}

function relocateVideoIntoDateLayer(videoPath, root = downloadsRoot()) {
  const raw = String(videoPath || "").trim();
  if (!raw) return "";
  const resolved = path.resolve(raw);
  if (!isInsideRoot(resolved, root)) return resolved;
  const videoFolder = path.dirname(resolved);
  if (path.resolve(videoFolder) === path.resolve(root)) return resolved;
  const nextFolder = relocateDirectory(videoFolder);
  return path.join(nextFolder, path.basename(resolved));
}

function migrateDownloadTree(root = downloadsRoot()) {
  const base = path.resolve(root);
  if (!fs.existsSync(base)) return [];
  const moved = [];
  let authors = [];
  try {
    authors = fs.readdirSync(base, { withFileTypes: true });
  } catch (_) {
    return moved;
  }
  for (const author of authors) {
    if (!author.isDirectory() || author.name.startsWith(".")) continue;
    if (author.name === LEGACY_SHEET_DIR_NAME || isDateLayerName(author.name)) continue;
    const authorPath = path.join(base, author.name);
    let children = [];
    try {
      children = fs.readdirSync(authorPath, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const child of children) {
      if (!child.isDirectory() || isDateLayerName(child.name)) continue;
      if (!compactDateFromName(child.name)) continue;
      const src = path.join(authorPath, child.name);
      const dest = relocateDirectory(src);
      if (!fs.existsSync(src) && path.resolve(dest) !== path.resolve(src)) moved.push(dest);
    }
  }
  return moved;
}

// Where a sheet, the six dedup PNGs, and「打开生成目录」go:
// 1. Innermost directory of the current video (downloads/作者/YYYYMMDD/作品文件夹/).
// 2. Directory of an existing sheet, when that sheet is not in the old shared dump.
// 3. downloads/_未关联作品/YYYYMMDD (the day it is saved) when no video folder is known.
function fallbackOutputDir(date = new Date()) {
  return path.join(downloadsRoot(), UNASSIGNED_DIR_NAME, todayStamp(date));
}

function outputDirFor(options = {}) {
  const root = options.downloadsRoot || downloadsRoot();
  let videoPath = options.videoPath || "";
  if (videoPath) videoPath = relocateVideoIntoDateLayer(videoPath, root);
  const sheetPath = options.sheetPath || "";
  const fromVideo = directoryOfFile(videoPath);
  if (fromVideo && !isLegacyCentralDump(fromVideo)) return fromVideo;
  const fromSheet = directoryOfFile(sheetPath);
  if (fromSheet && !isLegacyCentralDump(fromSheet)) return fromSheet;
  return fallbackOutputDir(options.now instanceof Date ? options.now : new Date());
}

function sanitizeFileName(name) {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "角色设定图";
}

function shortTitleFromVideo(videoPath) {
  const name = path.parse(videoPath).name;
  const date = (name.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1];
  let title = name
    .replace(/^\d{4}-\d{2}-\d{2}_?/, "")
    .replace(/_?\d{15,}$/, "")
    .replace(/#[^#\s]*/g, " ")
    .replace(/_+/g, " ");
  title = sanitizeFileName(title);
  return date ? `${date}_${title}` : title;
}

function sheetPathFor(videoPath) {
  const dir = outputDirFor({ videoPath });
  fs.mkdirSync(dir, { recursive: true });
  const title = videoPath ? shortTitleFromVideo(videoPath) : "未命名";
  return path.join(dir, `${title}_角色设定图.png`);
}

function sheetDownloadPath(preferred, downloadName, videoPath) {
  const preferredDir = preferred ? path.dirname(preferred) : "";
  if (preferred && !isLegacyCentralDump(preferredDir)) {
    fs.mkdirSync(preferredDir, { recursive: true });
    return preferred;
  }
  const dir = outputDirFor({ videoPath });
  fs.mkdirSync(dir, { recursive: true });
  if (preferred) return path.join(dir, path.basename(preferred));
  const raw = downloadName || `豆包图片_${Date.now()}.png`;
  const ext = path.extname(raw) || ".png";
  const base = sanitizeFileName(path.basename(raw, ext));
  return path.join(dir, `${base}_${Date.now()}${ext}`);
}

module.exports = {
  projectRoot,
  resolvePython,
  loadProjectConfig,
  extractFrames,
  rankedFrames,
  downloadsRoot,
  todayStamp,
  compactDateFromName,
  fallbackOutputDir,
  outputDirFor,
  relocateVideoIntoDateLayer,
  migrateDownloadTree,
  isLegacyCentralDump,
  sanitizeFileName,
  shortTitleFromVideo,
  sheetPathFor,
  sheetDownloadPath,
};
