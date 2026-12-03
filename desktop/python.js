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

// Where a sheet, the six dedup PNGs, and「打开生成目录」go:
// 1. Directory of the current video file (the per-video download folder).
// 2. Directory of an existing sheet, when that sheet is not in the old shared dump.
// 3. downloads/_未关联作品 when no video folder is known.
function fallbackOutputDir() {
  return path.join(projectRoot(), "downloads", UNASSIGNED_DIR_NAME);
}

function outputDirFor(options = {}) {
  const videoPath = options.videoPath || "";
  const sheetPath = options.sheetPath || "";
  const fromVideo = directoryOfFile(videoPath);
  if (fromVideo && !isLegacyCentralDump(fromVideo)) return fromVideo;
  const fromSheet = directoryOfFile(sheetPath);
  if (fromSheet && !isLegacyCentralDump(fromSheet)) return fromSheet;
  return fallbackOutputDir();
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
  fallbackOutputDir,
  outputDirFor,
  isLegacyCentralDump,
  sanitizeFileName,
  shortTitleFromVideo,
  sheetPathFor,
  sheetDownloadPath,
};
