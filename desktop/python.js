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
const VIDEO_FILE_RE = /\.(mp4|mov|mkv|webm|avi)$/i;
const SHANGHAI_TZ = "Asia/Shanghai";

function downloadsRoot() {
  return path.join(projectRoot(), "downloads");
}

function shanghaiStamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHANGHAI_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type).value;
  return `${pick("year")}${pick("month")}${pick("day")}`;
}

function todayStamp(date = new Date()) {
  return shanghaiStamp(date);
}

function isDateLayerName(name) {
  const match = DATE_LAYER_RE.exec(String(name || ""));
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function stampFromRecordedAt(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const parsed = new Date(text);
    if (Number.isNaN(parsed.getTime())) return "";
    return shanghaiStamp(parsed);
  }
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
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

function listRelativeFiles(dir, prefix = "") {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const rel = prefix ? path.join(prefix, entry.name) : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listRelativeFiles(full, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function sameFileSize(left, right) {
  try {
    const a = fs.statSync(left);
    const b = fs.statSync(right);
    return a.isFile() && b.isFile() && a.size === b.size;
  } catch (_) {
    return false;
  }
}

function isSizeMatchedSuperset(src, dest) {
  if (!fs.existsSync(dest)) return false;
  for (const rel of listRelativeFiles(src)) {
    if (!sameFileSize(path.join(src, rel), path.join(dest, rel))) return false;
  }
  return true;
}

function copyTreeNoOverwrite(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  let entries = [];
  try {
    entries = fs.readdirSync(src, { withFileTypes: true });
  } catch (_) {
    return;
  }
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    try {
      if (entry.isDirectory()) copyTreeNoOverwrite(from, to);
      else if (entry.isFile() && !fs.existsSync(to)) {
        fs.copyFileSync(from, to);
        try {
          const stat = fs.statSync(from);
          fs.utimesSync(to, stat.atime, stat.mtime);
        } catch (_) {
          /* the copy is still usable if its clock cannot be restored */
        }
      }
    } catch (_) {
      /* locked or busy; leave this entry for a later run */
    }
  }
}

function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    try {
      if (fs.statSync(full).isDirectory()) removeEmptyDirs(full);
    } catch (_) {
      /* ignore */
    }
  }
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch (_) {
    /* not empty, or still locked */
  }
}

function removeVerifiedSource(src, dest) {
  if (!isSizeMatchedSuperset(src, dest)) return;
  for (const rel of listRelativeFiles(src)) {
    const from = path.join(src, rel);
    const to = path.join(dest, rel);
    if (!sameFileSize(from, to)) continue;
    try {
      fs.unlinkSync(from);
    } catch (_) {
      /* WinError 5/32: the file is open elsewhere. Keep it. */
    }
  }
  removeEmptyDirs(src);
}

// Move a directory. Never overwrite a destination file, and never delete the
// source until every source file has a same-size copy at the destination.
function moveEntryNoDelete(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest)) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (_) {
      /* folder is locked (Jianying often holds the mp4); copy what we can */
    }
  }
  let srcStat;
  try {
    srcStat = fs.statSync(src);
  } catch (_) {
    return;
  }
  if (srcStat.isDirectory()) {
    copyTreeNoOverwrite(src, dest);
    removeVerifiedSource(src, dest);
    return;
  }
  if (!fs.existsSync(dest)) {
    try {
      fs.copyFileSync(src, dest);
      const stat = fs.statSync(src);
      fs.utimesSync(dest, stat.atime, stat.mtime);
    } catch (_) {
      return;
    }
  }
  if (sameFileSize(src, dest)) {
    try {
      fs.unlinkSync(src);
    } catch (_) {
      /* keep the locked source */
    }
  }
}

function readManifestStamps(root) {
  const byId = new Map();
  const byFolderName = new Map();
  const byResolved = new Map();
  const file = path.join(root, "download_manifest.jsonl");
  if (!fs.existsSync(file)) return { byId, byFolderName, byResolved };
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (_) {
    return { byId, byFolderName, byResolved };
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (!record || typeof record !== "object") continue;
    const stamp = stampFromRecordedAt(record.recorded_at);
    if (!stamp) continue;
    if (record.aweme_id) byId.set(String(record.aweme_id), stamp);
    const rawPaths = [];
    if (Array.isArray(record.file_paths)) rawPaths.push(...record.file_paths);
    if (typeof record.file_path === "string") rawPaths.push(record.file_path);
    for (const raw of rawPaths) {
      if (typeof raw !== "string" || !raw.trim()) continue;
      const normalized = raw.replace(/\\/g, "/");
      const abs = path.isAbsolute(normalized) ? normalized : path.resolve(root, normalized);
      const folder = path.resolve(path.dirname(abs));
      byResolved.set(folder, stamp);
      byFolderName.set(path.basename(folder), stamp);
    }
  }
  return { byId, byFolderName, byResolved };
}

function earliestFileTime(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const times = [];
    if (stat.mtimeMs > 0) times.push(stat.mtime);
    if (stat.birthtimeMs > 86400000) times.push(stat.birthtime);
    if (!times.length) return null;
    return times.reduce((earliest, value) => (value < earliest ? value : earliest));
  } catch (_) {
    return null;
  }
}

function stampFromFilesystem(folder) {
  let earliest = earliestFileTime(folder);
  let entries = [];
  try {
    entries = fs.readdirSync(folder);
  } catch (_) {
    entries = [];
  }
  for (const name of entries) {
    if (!VIDEO_FILE_RE.test(name)) continue;
    const when = earliestFileTime(path.join(folder, name));
    if (when && (!earliest || when < earliest)) earliest = when;
  }
  return earliest ? shanghaiStamp(earliest) : "";
}

function downloadStampForFolder(folder, index) {
  const base = path.basename(folder);
  const id = (base.match(/(?:^|_)(\d{15,20})$/) || [])[1];
  if (id && index.byId.get(id)) return index.byId.get(id);
  const resolved = path.resolve(folder);
  if (index.byResolved.get(resolved)) return index.byResolved.get(resolved);
  if (index.byFolderName.get(base)) return index.byFolderName.get(base);
  return stampFromFilesystem(folder);
}

function looksLikeVideoFolder(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return false;
  }
  return entries.some((name) => {
    if (!VIDEO_FILE_RE.test(name)) return false;
    try {
      return fs.statSync(path.join(dir, name)).isFile();
    } catch (_) {
      return false;
    }
  });
}

function relocateDirectory(videoFolder, root, index) {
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
  if (isDateLayerName(name)) return resolved;
  const parent = path.dirname(resolved);
  const parentName = path.basename(parent);
  const authorDir = isDateLayerName(parentName) ? path.dirname(parent) : parent;
  if (path.resolve(authorDir) === path.resolve(root)) return resolved;
  const ymd = downloadStampForFolder(resolved, index);
  if (!ymd) return resolved;
  if (isDateLayerName(parentName) && parentName === ymd) return resolved;
  const dest = path.join(authorDir, ymd, name);
  if (path.resolve(dest) === resolved) return resolved;
  moveEntryNoDelete(resolved, dest);
  if (!fs.existsSync(resolved)) {
    try {
      if (isDateLayerName(parentName) && fs.existsSync(parent) && fs.readdirSync(parent).length === 0) {
        fs.rmdirSync(parent);
      }
    } catch (_) {
      /* leave an empty date folder if it cannot be removed */
    }
  }
  return fs.existsSync(dest) ? dest : resolved;
}

function relocateVideoIntoDateLayer(videoPath, root = downloadsRoot()) {
  const raw = String(videoPath || "").trim();
  if (!raw) return "";
  const resolved = path.resolve(raw);
  const base = path.resolve(root);
  if (!isInsideRoot(resolved, base)) return resolved;
  const videoFolder = path.dirname(resolved);
  if (path.resolve(videoFolder) === base || path.resolve(path.dirname(videoFolder)) === base) return resolved;
  const index = readManifestStamps(base);
  const nextFolder = relocateDirectory(videoFolder, base, index);
  const preferred = path.join(nextFolder, path.basename(resolved));
  if (fs.existsSync(preferred)) return preferred;
  return fs.existsSync(resolved) ? resolved : preferred;
}

function migrateDownloadTree(root = downloadsRoot()) {
  const base = path.resolve(root);
  if (!fs.existsSync(base)) return [];
  const index = readManifestStamps(base);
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
    const folders = [];
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith(".")) continue;
      const childPath = path.join(authorPath, child.name);
      if (isDateLayerName(child.name)) {
        let nested = [];
        try {
          nested = fs.readdirSync(childPath, { withFileTypes: true });
        } catch (_) {
          continue;
        }
        for (const grand of nested) {
          if (!grand.isDirectory() || isDateLayerName(grand.name)) continue;
          const folder = path.join(childPath, grand.name);
          if (looksLikeVideoFolder(folder)) folders.push(folder);
        }
        continue;
      }
      if (looksLikeVideoFolder(childPath)) folders.push(childPath);
    }
    for (const src of folders) {
      try {
        const dest = relocateDirectory(src, base, index);
        if (!fs.existsSync(src) && path.resolve(dest) !== path.resolve(src)) moved.push(dest);
      } catch (_) {
        /* one locked folder must not stop the rest of the tree */
      }
    }
  }
  return moved;
}

// Where a sheet, the six dedup PNGs, and「打开生成目录」go:
// 1. Innermost directory of the current video (downloads/作者/YYYYMMDD/作品文件夹/).
// 2. Directory of an existing sheet, when that sheet is not in the old shared dump.
// 3. downloads/_未关联作品/YYYYMMDD (today in Asia/Shanghai) when no video folder is known.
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
  shanghaiStamp,
  stampFromRecordedAt,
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
