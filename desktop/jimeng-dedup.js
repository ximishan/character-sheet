"use strict";

const { BrowserWindow, screen, nativeImage } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const python = require("./python");

const CANVAS_WIDTH = 498;
const CANVAS_HEIGHT = 620;
const RENDER_SCALE = 2;
const COVER_ROTATION_DEG = -4;

// Card boxes from desktop/assets/jimeng-chrome.png (same as the live upload-card crop).
// The official .attachment formula uses this rectangle as 100cqw x 100cqh.
const COVER_CARD = { left: 14, top: 57, width: 470, height: 265 };
// Bottom workbench slot, aligned to the chrome plus; not rotated.
// Official .replication-upload .media-thumb is 160x160 / radius 8px on another form.
// This tools-panel slot matches the chrome plus at 103x102 with a ~12px corner.
const CHARACTER_SLOT = { left: 141, top: 418, width: 103, height: 102, radius: 12 };

// Official Jimeng .attachment sizing: fit a rect rotated 4deg with 48px padding.
const ATTACHMENT_COS = 0.99756; // cos(4deg)
const ATTACHMENT_SIN = 0.06976; // sin(4deg)
const ATTACHMENT_PAD = 48;
const ATTACHMENT_RADIUS = 16;

const COVER_VARIANTS = [
  { x: 3, y: 6, width: 495, height: 325 },
  { x: 9, y: 7, width: 489, height: 319 },
  { x: 8, y: 5, width: 490, height: 331 },
];

// Frame the character thumbnail and the plus, not the cover.
// On jimeng-chrome.png (498×620) the slot is y=418–520 and the plus plate
// is x=254–356, y=418–519. Crops that start near y=315 include the tilted
// cover's lower edge and ~100px of empty panel above the photo.
const CHARACTER_VARIANTS = [
  { x: 9, y: 392, width: 485, height: 156 },
  { x: 8, y: 386, width: 489, height: 162 },
  { x: 2, y: 396, width: 496, height: 150 },
];

function scaled(px) {
  return Math.round(px * RENDER_SCALE);
}

function canvasPixelSize() {
  return { width: scaled(CANVAS_WIDTH), height: scaled(CANVAS_HEIGHT) };
}

function chromePath() {
  return path.join(__dirname, "assets", "jimeng-chrome.png");
}

function dedupDir(videoPath = "", sheetPath = "") {
  const dir = python.outputDirFor({ videoPath, sheetPath });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mimeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/jpeg";
}

function dataUrlFor(filePath) {
  const buf = fs.readFileSync(filePath);
  return `data:${mimeFor(filePath)};base64,${buf.toString("base64")}`;
}

function shortTitle(videoPath, sheetPath) {
  if (videoPath) return python.shortTitleFromVideo(videoPath);
  const base = path.parse(sheetPath || "").name.replace(/_角色设定图$/, "");
  return python.sanitizeFileName(base) || "角色设定图";
}

function findExistingCover(videoPath) {
  if (!videoPath) return "";
  const dir = path.dirname(videoPath);
  const base = path.parse(videoPath).name;
  const exts = [".jpg", ".jpeg", ".png", ".webp", ".JPG", ".JPEG", ".PNG", ".WEBP"];
  for (const ext of exts) {
    const candidate = path.join(dir, `${base}${ext}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) return candidate;
  }
  return "";
}

function resolveFfmpeg() {
  const extra = [];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    extra.push(
      path.join(pf, "ffmpeg", "bin", "ffmpeg.exe"),
      path.join(pf86, "ffmpeg", "bin", "ffmpeg.exe"),
      path.join(python.projectRoot(), "vendor", "ffmpeg", "ffmpeg.exe"),
      path.join(python.projectRoot(), "vendor", "ffmpeg", "bin", "ffmpeg.exe")
    );
  } else {
    extra.push("/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg");
  }
  for (const candidate of extra) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
}

function extractCoverWithFfmpeg(videoPath, dest) {
  const ffmpeg = resolveFfmpeg();
  const attempts = [
    ["-y", "-ss", "0.5", "-i", videoPath, "-frames:v", "1", "-q:v", "2", dest],
    ["-y", "-ss", "0", "-i", videoPath, "-frames:v", "1", "-q:v", "2", dest],
  ];
  return new Promise((resolve, reject) => {
    const tryNext = (index) => {
      if (index >= attempts.length) {
        reject(new Error("ffmpeg 未能从视频中抽出封面"));
        return;
      }
      try {
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
      } catch (_) {
        /* ignore */
      }
      const child = spawn(ffmpeg, attempts[index], { windowsHide: true });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", (err) => {
        if (index === 0 && (err.code === "ENOENT" || /ffmpeg/i.test(err.message))) {
          reject(new Error("未找到 ffmpeg，请确认本机已安装并加入 PATH"));
          return;
        }
        tryNext(index + 1);
      });
      child.on("close", (code) => {
        if (code === 0 && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
          resolve(dest);
          return;
        }
        tryNext(index + 1);
      });
    };
    tryNext(0);
  });
}

async function resolveCoverPath(videoPath, frames, onLog) {
  const existing = findExistingCover(videoPath);
  if (existing) {
    if (onLog) onLog(`使用视频同名封面：${existing}`);
    return existing;
  }
  if (!videoPath || !fs.existsSync(videoPath)) {
    const fallback = (frames || []).find((file) => file && fs.existsSync(file));
    if (fallback) {
      if (onLog) onLog(`未找到封面，改用已抽出的参考帧：${fallback}`);
      return fallback;
    }
    throw new Error("没有可用的视频封面。请把与视频同名的 .jpg 封面放在视频旁边，或安装 ffmpeg 以便自动抽帧。");
  }
  const dest = path.join(os.tmpdir(), `jimeng-cover-${Date.now()}.jpg`);
  if (onLog) onLog("未找到同名封面，正在用 ffmpeg 从视频抽一帧…");
  try {
    const extracted = await extractCoverWithFfmpeg(videoPath, dest);
    if (onLog) onLog(`已从视频抽出封面：${extracted}`);
    return extracted;
  } catch (err) {
    const fallback = (frames || []).find((file) => file && fs.existsSync(file));
    if (fallback) {
      if (onLog) onLog(`抽封面失败（${err.message}），改用已抽出的参考帧。`);
      return fallback;
    }
    throw err;
  }
}

function imageAspectRatio(filePath, fallback = 9 / 16) {
  try {
    const img = nativeImage.createFromPath(filePath);
    if (img && !img.isEmpty()) {
      const size = img.getSize();
      if (size.width > 0 && size.height > 0) return size.width / size.height;
    }
  } catch (_) {
    /* fall through */
  }
  return fallback;
}

function buildHtml(coverDataUrl, characterDataUrl, coverAspectRatio) {
  const chrome = dataUrlFor(chromePath());
  const ar = Number(coverAspectRatio) > 0 ? Number(coverAspectRatio) : 9 / 16;
  const stroke = 0.5 * RENDER_SCALE;
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: ${scaled(CANVAS_WIDTH)}px;
      height: ${scaled(CANVAS_HEIGHT)}px;
      background: #1B1B1B;
      overflow: hidden;
    }
    * { box-sizing: border-box; }
    .page {
      position: relative;
      width: ${scaled(CANVAS_WIDTH)}px;
      height: ${scaled(CANVAS_HEIGHT)}px;
      background-color: #1B1B1B;
      background-image: url("${chrome}");
      background-repeat: no-repeat;
      background-position: 0 0;
      background-size: ${scaled(CANVAS_WIDTH)}px ${scaled(CANVAS_HEIGHT)}px;
    }
    /* Official: .upload-attachment > div:first-child { container-type: size; } */
    .upload-attachment {
      position: absolute;
      left: ${scaled(COVER_CARD.left)}px;
      top: ${scaled(COVER_CARD.top)}px;
      width: ${scaled(COVER_CARD.width)}px;
      height: ${scaled(COVER_CARD.height)}px;
    }
    .upload-attachment > .cq {
      container-type: size;
      width: 100%;
      height: 100%;
      position: relative;
    }
    .attachment {
      --attachment-aspect-ratio: ${ar};
      --attachment-height: min(
        calc((100cqw - ${scaled(ATTACHMENT_PAD)}px) / (var(--attachment-aspect-ratio) * ${ATTACHMENT_COS} + ${ATTACHMENT_SIN})),
        calc((100cqh - ${scaled(ATTACHMENT_PAD)}px) / (var(--attachment-aspect-ratio) * ${ATTACHMENT_SIN} + ${ATTACHMENT_COS}))
      );
      border-radius: ${scaled(ATTACHMENT_RADIUS)}px;
      height: var(--attachment-height);
      width: calc(var(--attachment-height) * var(--attachment-aspect-ratio));
      left: 50%;
      top: 50%;
      position: absolute;
      transform: translate(-50%, -50%) rotate(${COVER_ROTATION_DEG}deg);
      overflow: hidden;
      background: #111111;
    }
    .attachment::after {
      border-radius: inherit;
      box-shadow: inset 0 0 0 ${stroke}px rgba(255,255,255,0.08);
      content: "";
      inset: 0;
      pointer-events: none;
      position: absolute;
    }
    .attachment img {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      object-fit: contain;
      object-position: center;
    }
    .media-thumb {
      position: absolute;
      overflow: hidden;
      left: ${scaled(CHARACTER_SLOT.left)}px;
      top: ${scaled(CHARACTER_SLOT.top)}px;
      width: ${scaled(CHARACTER_SLOT.width)}px;
      height: ${scaled(CHARACTER_SLOT.height)}px;
      border-radius: ${scaled(CHARACTER_SLOT.radius)}px;
      background: #ffffff;
    }
    .media-thumb img {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      object-fit: contain;
      object-position: center;
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="upload-attachment">
      <div class="cq">
        <div class="attachment"><img src="${coverDataUrl}" alt="" /></div>
      </div>
    </div>
    <div class="media-thumb"><img src="${characterDataUrl}" alt="" /></div>
  </div>
</body>
</html>`;
}

function displayScaleFactor() {
  try {
    const display = screen.getPrimaryDisplay();
    return display && display.scaleFactor ? display.scaleFactor : 1;
  } catch (_) {
    return 1;
  }
}

async function waitForImages(win) {
  await win.webContents.executeJavaScript(`
    Promise.all(Array.from(document.images).map((img) => {
      if (img.complete && img.naturalWidth) return Promise.resolve();
      return new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    }))
  `);
  await sleep(120);
}

function normalizeCanvas(image) {
  const { width: targetW, height: targetH } = canvasPixelSize();
  const winW = targetW + 2;
  const winH = targetH + 2;
  const size = image.getSize();
  if (size.width === targetW && size.height === targetH) return image;
  // Capture may include the +2 CSS-pixel sliver and/or display-scale device pixels.
  // Crop the page area first, then scale to 996x1240 with quality best.
  let cropped = image;
  if (size.width > 0 && size.height > 0) {
    const scaleX = size.width / winW;
    const scaleY = size.height / winH;
    const cropW = Math.min(size.width, Math.max(1, Math.round(targetW * scaleX)));
    const cropH = Math.min(size.height, Math.max(1, Math.round(targetH * scaleY)));
    if (cropW < size.width || cropH < size.height) {
      cropped = image.crop({ x: 0, y: 0, width: cropW, height: cropH });
    }
  }
  const cs = cropped.getSize();
  if (cs.width === targetW && cs.height === targetH) return cropped;
  return cropped.resize({ width: targetW, height: targetH, quality: "best" });
}

async function captureComposite(coverPath, characterPath) {
  if (!fs.existsSync(chromePath())) {
    throw new Error(`缺少即梦模板文件：${chromePath()}`);
  }
  const html = buildHtml(dataUrlFor(coverPath), dataUrlFor(characterPath), imageAspectRatio(coverPath));
  const { width: targetW, height: targetH } = canvasPixelSize();
  const winW = targetW + 2;
  const winH = targetH + 2;
  const win = new BrowserWindow({
    width: winW,
    height: winH,
    useContentSize: true,
    show: false,
    frame: false,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: "#1B1B1B",
    webPreferences: {
      zoomFactor: 1,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      offscreen: false,
    },
  });
  try {
    try {
      win.webContents.setZoomFactor(1);
    } catch (_) {
      /* older electron */
    }
    const htmlPath = path.join(os.tmpdir(), `jimeng-dedup-${process.pid}-${Date.now()}.html`);
    fs.writeFileSync(htmlPath, html, "utf8");
    try {
      await win.loadFile(htmlPath);
      await waitForImages(win);
      let image = await win.webContents.capturePage();
      if (!image || image.isEmpty()) {
        // Hidden windows on some setups need a brief off-screen show.
        const { width: sw } = screen.getPrimaryDisplay().workAreaSize;
        win.setPosition(Math.max(0, sw + 100), 0);
        win.showInactive();
        await sleep(200);
        await waitForImages(win);
        image = await win.webContents.capturePage();
        win.hide();
      }
      if (!image || image.isEmpty()) {
        throw new Error("截取即梦上传页失败");
      }
      return normalizeCanvas(image);
    } finally {
      try {
        fs.unlinkSync(htmlPath);
      } catch (_) {
        /* ignore */
      }
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function clampCrop(rect, bounds) {
  const maxW = bounds && bounds.width ? bounds.width : canvasPixelSize().width;
  const maxH = bounds && bounds.height ? bounds.height : canvasPixelSize().height;
  const x = Math.max(0, Math.min(rect.x, maxW - 1));
  const y = Math.max(0, Math.min(rect.y, maxH - 1));
  const width = Math.max(1, Math.min(rect.width, maxW - x));
  const height = Math.max(1, Math.min(rect.height, maxH - y));
  return { x, y, width, height };
}

function characterCropRects(canvas) {
  const size = canvas.getSize();
  const row = findCharacterRow(canvas);
  if (!row) {
    return CHARACTER_VARIANTS.map((rect) => ({
      x: scaled(rect.x),
      y: scaled(rect.y),
      width: scaled(rect.width),
      height: scaled(rect.height),
    }));
  }
  // Small dark margins around the character photo and the plus, with slight jitter.
  const jitter = [
    { top: 52, bottom: 56, x: 18, right: 8 },
    { top: 64, bottom: 62, x: 16, right: 6 },
    { top: 44, bottom: 50, x: 4, right: 2 },
  ];
  return jitter.map((pad) =>
    clampCrop(
      {
        x: pad.x,
        y: row.y - pad.top,
        width: size.width - pad.x - pad.right,
        height: row.height + pad.top + pad.bottom,
      },
      size
    )
  );
}

function findCharacterRow(canvas) {
  const { width, height } = canvas.getSize();
  if (width < 10 || height < 10) return null;
  const bitmap = canvas.toBitmap();
  const searchTop = Math.floor(height * 0.45);
  const hits = [];
  for (let y = searchTop; y < height; y += 1) {
    let whiteRun = 0;
    let plateRun = 0;
    let hit = false;
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const b = bitmap[i];
      const g = bitmap[i + 1];
      const r = bitmap[i + 2];
      if (r > 210 && g > 210 && b > 210) {
        whiteRun += 1;
        if (whiteRun >= 25) hit = true;
      } else {
        whiteRun = 0;
      }
      const lum = Math.max(r, g, b);
      const sat = lum - Math.min(r, g, b);
      if (lum >= 45 && lum <= 70 && sat <= 15) {
        plateRun += 1;
        if (plateRun >= 60) hit = true;
      } else {
        plateRun = 0;
      }
    }
    hits.push(hit);
  }
  let best = null;
  let start = -1;
  for (let i = 0; i <= hits.length; i += 1) {
    const on = i < hits.length && hits[i];
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      const len = i - start;
      if (!best || len > best.len) best = { start, len };
      start = -1;
    }
  }
  if (!best || best.len < 80) return null;
  const y0 = searchTop + best.start;
  const y1 = y0 + best.len - 1;
  let minX = width;
  let maxX = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const b = bitmap[i];
      const g = bitmap[i + 1];
      const r = bitmap[i + 2];
      const white = r > 210 && g > 210 && b > 210;
      const lum = Math.max(r, g, b);
      const sat = lum - Math.min(r, g, b);
      const plate = lum >= 45 && lum <= 70 && sat <= 15;
      if (white || plate) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (maxX <= minX) return null;
  return { x: minX, y: y0, width: maxX - minX + 1, height: y1 - y0 + 1 };
}

function exportVariants(canvas, variants, destDir, title, kind, options = {}) {
  const paths = [];
  const size = canvas.getSize();
  const alreadyScaled = !!options.alreadyScaled;
  variants.forEach((rect, index) => {
    const scaledRect = alreadyScaled
      ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      : {
          x: scaled(rect.x),
          y: scaled(rect.y),
          width: scaled(rect.width),
          height: scaled(rect.height),
        };
    const cropped = canvas.crop(clampCrop(scaledRect, size));
    const dest = path.join(destDir, python.fitLeafName(destDir, `${title}_${kind}_去重${index + 1}.png`));
    fs.writeFileSync(dest, cropped.toPNG());
    paths.push(dest);
  });
  return paths;
}

function canGenerate(options = {}) {
  const sheetPath = options.sheetPath || "";
  const videoPath = options.videoPath || "";
  const sheetOk = !!(sheetPath && fs.existsSync(sheetPath) && fs.statSync(sheetPath).size > 0);
  const videoOk = !!(videoPath && fs.existsSync(videoPath));
  const hasCover = !!findExistingCover(videoPath);
  const hasFrame = Array.isArray(options.frames) && options.frames.some((file) => file && fs.existsSync(file));
  return sheetOk && (videoOk || hasCover || hasFrame);
}

async function generate(options = {}) {
  const videoPath = options.videoPath || "";
  const sheetPath = options.sheetPath || "";
  const frames = options.frames || [];
  const onLog = options.onLog;
  if (!sheetPath || !fs.existsSync(sheetPath) || fs.statSync(sheetPath).size <= 0) {
    throw new Error("还没有角色设定图，请等豆包保存完成后再生成去重截图。");
  }
  const coverPath = await resolveCoverPath(videoPath, frames, onLog);
  if (onLog) onLog(`使用人物设定图：${sheetPath}`);
  const canvas = await captureComposite(coverPath, sheetPath);
  const title = shortTitle(videoPath, sheetPath);
  const destDir = dedupDir(videoPath, sheetPath);
  const covers = exportVariants(canvas, COVER_VARIANTS, destDir, title, "封面");
  const characterRects = characterCropRects(canvas);
  if (onLog && characterRects[0]) {
    const r = characterRects[0];
    onLog(`人物裁剪：x=${r.x} y=${r.y} w=${r.width} h=${r.height}`);
  }
  const characters = exportVariants(canvas, characterRects, destDir, title, "人物", { alreadyScaled: true });
  const files = [...covers, ...characters];
  if (onLog) {
    onLog(`已生成 ${files.length} 张去重截图，保存到：${destDir}`);
    for (const file of files) onLog(`  ${file}`);
  }
  return { dir: destDir, files, covers, characters };
}

module.exports = {
  canGenerate,
  generate,
  dedupDir,
  findExistingCover,
  COVER_VARIANTS,
  CHARACTER_VARIANTS,
  findCharacterRow,
  characterCropRects,
};
