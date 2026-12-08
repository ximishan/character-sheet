"use strict";

const { app, BrowserWindow, BrowserView, ipcMain, dialog, clipboard, nativeImage, net, session, shell, Menu } = require("electron");
const fs = require("fs");
const path = require("path");
const { DEFAULT_PROMPT, DOUBAO_URL, PARTITION, CHROME_UA } = require("./constants");
const doubao = require("./doubao");
const python = require("./python");
const downloader = require("./download");
const dedup = require("./jimeng-dedup");
const profile = require("./profile");
const { parseLinkLines, createLinkQueue, runSerial } = require("./link-queue");
const { createWatcher } = require("./watch");

const SIDEBAR_WIDTH = 520;
const GENERATE_TIMEOUT_MS = 180000;
const THINKING_MAX_MS = 10 * 60 * 1000;

let mainWindow = null;
let doubaoView = null;
let watcher = null;
let busy = false;

let douyinWindow = null;
let pendingDownloadUrl = "";
let douyinSaveTimer = null;
let douyinCookieWatchInstalled = false;

const uiState = {
  loggedIn: false,
  needsLogin: true,
  douyinCookies: { ok: false, hasSession: false, hasCookies: false },
  douyinLoggedIn: false,
  watching: false,
  autoSend: true,
  attachAll: false,
  prompt: DEFAULT_PROMPT,
  url: "",
  watchDir: "",
  videoPath: "",
  frames: [],
  framesDir: "",
  uploadedFrames: [],
  sheetPath: "",
  profileItems: [],
  profileNickname: "",
  batchRunning: false,
  queueRunning: false,
  linkQueue: [],
  status: "正在打开网页版豆包…",
  logs: [],
};

let batchCancel = false;
let queueStop = false;
const linkQueue = createLinkQueue();
uiState.linkQueue = linkQueue.items;

function emit(type, payload = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("ui-event", { type, ...payload, state: snapshot() });
  }
}

function previewDataUrl(filePath) {
  try {
    const buf = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === ".png" ? "image/png" : "image/jpeg";
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch (_) {
    return "";
  }
}

function snapshot() {
  uiState.douyinCookies = downloader.cookieStatus();
  uiState.douyinLoggedIn = !!uiState.douyinCookies.ok;
  return {
    ...uiState,
    busy,
    logs: uiState.logs.slice(-80),
    framePreviews: (uiState.frames || []).map(previewDataUrl).filter(Boolean),
    canGenerateDedup: dedup.canGenerate({
      videoPath: uiState.videoPath,
      sheetPath: uiState.sheetPath,
      frames: uiState.frames,
    }),
  };
}

function log(message) {
  const line = `${timestamp()}  ${message}`;
  uiState.logs.push(line);
  if (uiState.logs.length > 200) uiState.logs.splice(0, uiState.logs.length - 200);
  emit("log", { message: line });
}

function timestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function setStatus(status) {
  uiState.status = status;
  emit("status");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function layoutViews() {
  if (!mainWindow || !doubaoView) return;
  const [width, height] = mainWindow.getContentSize();
  doubaoView.setBounds({
    x: SIDEBAR_WIDTH,
    y: 0,
    width: Math.max(200, width - SIDEBAR_WIDTH),
    height,
  });
}

function doubaoSession() {
  return session.fromPartition(PARTITION);
}

function createWindow() {
  const sess = doubaoSession();
  sess.setUserAgent(CHROME_UA);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: "角色设定图",
    backgroundColor: "#f6f3ee",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  doubaoView = new BrowserView({
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  doubaoView.webContents.setUserAgent(CHROME_UA);
  mainWindow.addBrowserView(doubaoView);
  layoutViews();

  doubaoView.webContents.setWindowOpenHandler(({ url }) => {
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        parent: mainWindow,
        width: 520,
        height: 720,
        autoHideMenuBar: true,
        webPreferences: {
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  doubaoView.webContents.on("did-finish-load", () => {
    refreshLogin().catch(() => {});
  });
  doubaoView.webContents.on("did-navigate", () => {
    refreshLogin().catch(() => {});
  });
  doubaoView.webContents.on("did-navigate-in-page", () => {
    refreshLogin().catch(() => {});
  });

  sess.on("will-download", (event, item) => {
    try {
      const dest = python.sheetDownloadPath(uiState.sheetPath, item.getFilename(), uiState.videoPath);
      const suggested = item.getFilename() || "sheet.png";
      const ext = path.extname(suggested) || ".png";
      const tmpPath = tempImagePath("download", ext);
      item.setSavePath(tmpPath);
      item.once("done", (_evt, state) => {
        if (state === "completed") {
          if (!isPlausibleSheet(tmpPath)) {
            logRejectedSheet(tmpPath, "下载的文件不是豆包生成的设定图");
            discardTemp(tmpPath);
            return;
          }
          promoteTempSheet(tmpPath, dest);
          log(`已保存设定图：${dest}`);
          setStatus("已保存角色设定图");
          emit("saved", { sheetPath: dest });
          afterSheetSaved(dest).catch((err) => log(`生成去重截图失败：${err.message}`));
        } else {
          log(`保存未完成：${state}`);
          discardTemp(tmpPath);
        }
      });
    } catch (err) {
      log(`接管下载失败：${err.message}`);
    }
  });

  mainWindow.on("resize", layoutViews);
  mainWindow.on("closed", () => {
    mainWindow = null;
    doubaoView = null;
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.control && input.shift && input.key.toLowerCase() === "i") {
      const focused = doubaoView?.webContents;
      if (focused && !focused.isDevToolsOpened()) focused.openDevTools({ mode: "detach" });
      else if (focused) focused.closeDevTools();
      event.preventDefault();
    }
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
  doubaoView.webContents.loadURL(DOUBAO_URL);
  downloader.ensureDownloaderConfig();
  uiState.douyinCookies = downloader.cookieStatus();
  uiState.douyinLoggedIn = !!uiState.douyinCookies.ok;
  log("已打开网页版豆包，请在右侧登录（登录态会保存，下次不用再登）。");
  if (!uiState.douyinLoggedIn) {
    log("下载前需要先登录官方抖音网页，点左侧「登录抖音」。");
  }
  setStatus(uiState.loggedIn ? "可以粘贴抖音链接下载" : "请在右侧登录豆包，下载前再登录抖音");
}

function looksLikeDoubaoLoggedIn(url, title) {
  const href = String(url || "");
  const name = String(title || "");
  if (/passport|login|sso/i.test(href) && !/\/chat/i.test(href)) return false;
  return /doubao\.com\/(?:chat|drive|bot)/i.test(href) && /豆包/.test(name);
}

let execChain = Promise.resolve();
let debuggerReady = false;
let debuggerHooked = false;
const networkImages = [];
const networkUploads = [];
let lastExcludedSrcs = [];

function enqueueExec(fn) {
  const run = execChain.then(fn, fn);
  execChain = run.then(() => {}, () => {});
  return run;
}

function clickView(x, y) {
  if (!doubaoView) return;
  const wc = doubaoView.webContents;
  wc.sendInputEvent({ type: "mouseMove", x, y });
  wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
  wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
}

function clickComposerArea() {
  if (!doubaoView) return;
  const bounds = doubaoView.getBounds();
  clickView(Math.round(bounds.width * 0.55), Math.max(12, bounds.height - 88));
}

function clickNewChatArea() {
  if (!doubaoView) return;
  clickView(86, 86);
}

function pressEnter(withCtrl = false) {
  if (!doubaoView) return;
  const event = { type: "keyDown", keyCode: "Return" };
  if (withCtrl) event.modifiers = ["control"];
  doubaoView.webContents.sendInputEvent(event);
  doubaoView.webContents.sendInputEvent({ ...event, type: "keyUp" });
}

async function ensureDebugger() {
  const wc = doubaoView.webContents;
  if (!wc.debugger.isAttached()) {
    wc.debugger.attach("1.3");
    debuggerReady = false;
  }
  if (!debuggerHooked) {
    debuggerHooked = true;
    wc.debugger.on("detach", () => {
      debuggerReady = false;
    });
    wc.debugger.on("message", (_event, method, params) => {
      if (method === "Network.requestWillBeSent") {
        const req = (params && params.request) || {};
        const url = req.url || "";
        const verb = String(req.method || "").toUpperCase();
        if ((verb === "POST" || verb === "PUT") && /upload|tos|image|blob|file|multimedia|imagex|byteimg/i.test(url)) {
          networkUploads.push({
            requestId: params.requestId,
            url,
            started: Date.now(),
            finished: false,
            ok: false,
          });
        }
        return;
      }
      if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
        const item = networkUploads.find((entry) => entry.requestId === params.requestId);
        if (item) {
          item.finished = true;
          item.ok = method === "Network.loadingFinished";
          item.at = Date.now();
        }
        return;
      }
      if (method !== "Network.responseReceived") return;
      const resp = (params && params.response) || {};
      const url = resp.url || "";
      const mime = resp.mimeType || "";
      const headers = resp.headers || {};
      const len = Number(headers["Content-Length"] || headers["content-length"] || 0);
      if (!/image\//i.test(mime) && !/\.(png|jpe?g|webp)(\?|$)/i.test(url)) return;
      networkImages.push({
        requestId: params.requestId,
        url,
        mime,
        len,
        at: Date.now(),
      });
    });
  }
  if (!debuggerReady) {
    await wc.debugger.sendCommand("Runtime.enable");
    await wc.debugger.sendCommand("Page.enable");
    await wc.debugger.sendCommand("Network.enable");
    debuggerReady = true;
  }
}

async function evalViaDebugger(script) {
  await ensureDebugger();
  const response = await doubaoView.webContents.debugger.sendCommand("Runtime.evaluate", {
    expression: script,
    returnByValue: true,
    awaitPromise: false,
    userGesture: true,
  });
  if (response.exceptionDetails) {
    const detail = response.exceptionDetails;
    const msg =
      (detail.exception && (detail.exception.description || detail.exception.value)) ||
      detail.text ||
      "debugger evaluate failed";
    throw new Error(String(msg));
  }
  return response.result ? response.result.value : undefined;
}

async function tryOne(name, fn, errors) {
  try {
    return { ok: true, name, value: await fn() };
  } catch (err) {
    errors.push(`${name}: ${err.message}`);
    return null;
  }
}

async function execInDoubao(script) {
  const wc = doubaoView.webContents;
  const errors = [];
  const frames = [];
  try {
    if (wc.mainFrame) {
      frames.push(wc.mainFrame);
      if (Array.isArray(wc.mainFrame.framesInSubtree)) {
        for (const frame of wc.mainFrame.framesInSubtree) {
          if (frame && frame !== wc.mainFrame) frames.push(frame);
        }
      }
    }
  } catch (_) {}

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    const hit = await tryOne(`frame${i}`, () => frame.executeJavaScript(script, false), errors);
    if (hit) return hit.value;
  }

  const isolated = await tryOne(
    "isolated",
    () => wc.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]),
    errors
  );
  if (isolated) return isolated.value;

  const plain = await tryOne("exec", () => wc.executeJavaScript(script, false), errors);
  if (plain) return plain.value;

  const debug = await tryOne("debugger", () => evalViaDebugger(script), errors);
  if (debug) return debug.value;

  throw new Error(errors.join(" | ") || "no script runner");
}

async function execPage(script, defaultValue = null, timeoutMs = 8000, silent = false) {
  if (!doubaoView) return defaultValue;
  return enqueueExec(async () => {
    try {
      const result = await Promise.race([
        execInDoubao(script),
        new Promise((resolve) => setTimeout(() => resolve(Symbol.for("exec-timeout")), timeoutMs)),
      ]);
      if (result === Symbol.for("exec-timeout")) {
        if (!silent) log("读取豆包页面超时。");
        return defaultValue;
      }
      return result;
    } catch (err) {
      if (!silent) log(`读取豆包页面失败：${err.message}`);
      return defaultValue;
    }
  });
}

async function probeDoubaoJs() {
  if (!doubaoView) return null;
  const wc = doubaoView.webContents;
  const report = {
    at: new Date().toISOString(),
    url: wc.getURL(),
    title: wc.getTitle(),
    isLoading: wc.isLoading(),
    methods: {},
    frames: [],
  };
  const add = async (name, fn) => {
    try {
      report.methods[name] = { ok: true, result: await fn() };
    } catch (err) {
      report.methods[name] = { ok: false, error: err.message };
    }
  };
  await add("executeJavaScript", () => wc.executeJavaScript("1+1", false));
  await add("isolatedWorld", () => wc.executeJavaScriptInIsolatedWorld(1001, [{ code: "1+1" }]));
  try {
    if (wc.mainFrame) {
      const all = wc.mainFrame.framesInSubtree || [wc.mainFrame];
      all.forEach((frame, i) => {
        report.frames.push({ i, url: frame.url || "", name: frame.name || "" });
      });
      for (let i = 0; i < all.length; i += 1) {
        const frame = all[i];
        await add(`frame${i}`, () => frame.executeJavaScript("({href: location.href, title: document.title, plus: 1+1})", false));
      }
    }
  } catch (err) {
    report.frameError = err.message;
  }
  await add("debugger", () => evalViaDebugger("1+1"));
  const file = path.join(python.projectRoot(), "logs", "js-probe.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2), "utf8");
  const summary = Object.entries(report.methods)
    .map(([name, info]) => `${name}:${info.ok ? "ok" : "fail"}`)
    .join(", ");
  log(`豆包页面脚本探测：${summary || "无结果"}`);
  return report;
}

async function downloadSniffedImage(afterTs, dest) {
  const candidates = networkImages
    .filter((item) => item.at >= afterTs && (item.len >= 20000 || !item.len))
    .slice()
    .reverse();
  for (const item of candidates.slice(0, 8)) {
    const tmpPath = tempImagePath("sniffed", guessedImageExt(item.url || item.mime));
    try {
      if (debuggerReady && item.requestId) {
        const body = await doubaoView.webContents.debugger.sendCommand("Network.getResponseBody", {
          requestId: item.requestId,
        });
        if (body && body.body) {
          const buf = Buffer.from(body.body, body.base64Encoded ? "base64" : "utf8");
          if (buf.length >= 20000) {
            fs.writeFileSync(tmpPath, buf);
            if (!isPlausibleSheet(tmpPath)) {
              logRejectedSheet(tmpPath, "网络探测到的图不是设定图");
              discardTemp(tmpPath);
            } else {
              promoteTempSheet(tmpPath, dest);
              return { dest, url: item.url, bytes: buf.length, via: "debugger" };
            }
          }
        }
      }
    } catch (_) {
      discardTemp(tmpPath);
    }
    if (item.url && !item.url.startsWith("blob:") && !item.url.startsWith("data:")) {
      try {
        await saveImageToFile(item.url, tmpPath);
        const bytes = fs.existsSync(tmpPath) ? fs.statSync(tmpPath).size : 0;
        if (bytes >= 20000) {
          if (!isPlausibleSheet(tmpPath)) {
            logRejectedSheet(tmpPath, "网络探测到的图不是设定图");
            discardTemp(tmpPath);
          } else {
            promoteTempSheet(tmpPath, dest);
            return { dest, url: item.url, bytes, via: "request" };
          }
        } else {
          discardTemp(tmpPath);
        }
      } catch (_) {
        discardTemp(tmpPath);
      }
    }
  }
  return null;
}

async function refreshLogin() {
  const info = await execPage(doubao.inspectLogin(), null, 5000, true);
  const url = doubaoView && !doubaoView.webContents.isDestroyed() ? doubaoView.webContents.getURL() : "";
  const title = doubaoView && !doubaoView.webContents.isDestroyed() ? doubaoView.webContents.getTitle() : "";
  if (!info) {
    if (looksLikeDoubaoLoggedIn(url, title)) {
      uiState.loggedIn = true;
      uiState.needsLogin = false;
      emit("status");
    }
    return;
  }
  uiState.loggedIn = !!info.loggedIn || looksLikeDoubaoLoggedIn(url, title);
  uiState.needsLogin = !uiState.loggedIn;
  if (info.loggedIn) {
    if (uiState.status === "请在右侧登录豆包" || uiState.status === "正在打开网页版豆包…") {
      setStatus("已登录豆包。粘贴抖音链接即可下载并出设定图");
      log("已检测到豆包登录。");
    } else {
      emit("status");
    }
  } else {
    setStatus("请在右侧登录豆包");
    emit("status");
  }
}

async function focusDoubao() {
  if (!mainWindow || !doubaoView) return;
  mainWindow.focus();
  doubaoView.webContents.focus();
  clickComposerArea();
  await execPage(doubao.focusComposer(), false, 2500, true);
  await sleep(200);
}

const UPLOAD_MAX_SIDE = 1600;
const UPLOAD_JPEG_QUALITY = 85;

function compressImageForDoubao(filePath) {
  const image = nativeImage.createFromPath(filePath);
  if (image.isEmpty()) throw new Error(`无法读取参考图：${filePath}`);
  const size = image.getSize();
  const longSide = Math.max(size.width, size.height);
  let prepared = image;
  if (longSide > UPLOAD_MAX_SIDE) {
    const scale = UPLOAD_MAX_SIDE / longSide;
    prepared = image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: "best",
    });
  }
  const dest = tempImagePath("upload", ".jpg");
  fs.writeFileSync(dest, prepared.toJPEG(UPLOAD_JPEG_QUALITY));
  return dest;
}

async function pasteImage(filePath) {
  const uploadPath = compressImageForDoubao(filePath);
  try {
    const image = nativeImage.createFromPath(uploadPath);
    if (image.isEmpty()) throw new Error(`无法读取参考图：${filePath}`);
    const before = fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    const after = fs.statSync(uploadPath).size;
    const size = image.getSize();
    log(`参考图已压缩后上传：${path.basename(filePath)} ${Math.round(before / 1024)}KB → ${Math.round(after / 1024)}KB（${size.width}×${size.height}）`);
    clipboard.writeImage(image);
    await focusDoubao();
    doubaoView.webContents.paste();
    await sleep(900);
  } finally {
    discardTemp(uploadPath);
  }
}

async function waitFor(predicate, timeout, step = 400) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return true;
    await sleep(step);
  }
  return false;
}

async function waitUntilUploadReady(timeout = 180000) {
  setStatus("正在等待参考图上传完成…");
  log("正在监听参考图是否上传成功…");
  let lastLog = 0;
  let lastPercent = null;
  let lastProgressAt = Date.now();
  let sawAttached = false;
  const ok = await waitFor(async () => {
    const st = (await execPage(doubao.uploadStatus(), null, 3000, true)) || {};
    const pending = networkUploads.filter((item) => !item.finished && Date.now() - item.started < 60000);
    const finishedOk = networkUploads.some((item) => item.finished && item.ok && Date.now() - (item.at || 0) < 30000);
    if (st.attached) sawAttached = true;
    if (typeof st.percent === "number" && st.percent !== lastPercent) {
      lastPercent = st.percent;
      lastProgressAt = Date.now();
    }
    const pageReady = !!st.ready || (sawAttached && lastPercent != null && lastPercent >= 100);
    const netReady = pending.length === 0 && finishedOk;
    const nearlyDone = sawAttached && (!st.uploading || (lastPercent != null && lastPercent >= 100));
    const stalledHigh = sawAttached && lastPercent != null && lastPercent >= 95 && Date.now() - lastProgressAt > 8000;
    const ready = pageReady || nearlyDone || stalledHigh || (st.attached && netReady && !st.uploading);
    const now = Date.now();
    if (now - lastLog > 3000) {
      lastLog = now;
      if (typeof st.percent === "number") log(`参考图上传进度：${st.percent}%`);
      else if (st.uploading) log("参考图仍在上传…");
      else if (st.attached && pending.length) log("已看到附件，仍在等待上传结束…");
      else if (st.attached) log("已看到参考图附件，正在确认上传是否完成…");
      else if (!st.attached) log("还没有在输入框里看到参考图附件…");
    }
    return !!ready;
  }, timeout, 400);
  if (!ok) {
    const st = (await execPage(doubao.uploadStatus(), null, 3000, true)) || {};
    if (st.attached || sawAttached) {
      log("等待时间到了，但参考图附件已在输入框中，继续发送。");
      await sleep(400);
      return true;
    }
    throw new Error("参考图还没有上传成功，已停止发送。请确认右侧附件已显示完整后再点「发送到豆包」。");
  }
  log("参考图已上传成功。");
  await sleep(400);
  return true;
}

async function sendToDoubao() {
  if (!uiState.frames.length) throw new Error("还没有参考帧，请先选择或等待视频处理。");
  await refreshLogin();
  if (!uiState.loggedIn) throw new Error("请先在右侧登录网页版豆包。");

  const frames = uiState.attachAll ? uiState.frames : uiState.frames.slice(0, 1);
  uiState.uploadedFrames = frames.slice();
  setStatus("正在把参考图和提示词放入豆包…");
  log(`准备发送 ${frames.length} 张参考图。`);

  const sniffFrom = Date.now();
  try {
    await ensureDebugger();
  } catch (err) {
    log(`网络探测未启动：${err.message}`);
  }
  if (!uiState._jsProbed) {
    uiState._jsProbed = true;
    try {
      await probeDoubaoJs();
    } catch (err) {
      log(`脚本探测失败：${err.message}`);
    }
  }

  const beforeImages = (await execPage(doubao.listContentImages(), [], 5000, true)) || [];
  const beforeSrcs = beforeImages.map((item) => item.src).filter(Boolean);

  const startedNew = await execPage(doubao.clickNewChat(), false, 4000, true);
  if (startedNew) {
    log("已点击新对话。");
    await sleep(900);
  } else {
    log("未自动点到「新对话」，将在当前对话页继续。");
  }

  for (const frame of frames) {
    log(`粘贴参考图：${path.basename(frame)}`);
    await pasteImage(frame);
  }

  await waitUntilUploadReady();

  const typed = await execPage(doubao.insertPrompt(uiState.prompt), false, 4000, true);
  if (typed) {
    log("提示词已填入。");
  } else {
    await focusDoubao();
    doubaoView.webContents.insertText(uiState.prompt);
    await sleep(400);
    log("页面脚本不可用，已用系统输入方式填入提示词。");
  }

  if (!uiState.autoSend) {
    setStatus("参考图和提示词已放入输入框，请在右侧点击发送");
    log("已关闭自动发送，请在豆包里点击发送。发送后可点「保存最新生成图」。");
    return { sent: false, beforeSrcs, needClickSend: true, sniffFrom };
  }

  await focusDoubao();
  pressEnter(false);
  await sleep(400);
  const bounds = doubaoView.getBounds();
  clickView(Math.max(24, bounds.width - 72), Math.max(12, bounds.height - 78));
  log("已尝试用回车和发送按钮发出提示词。");
  await sleep(1500);
  await captureDoubaoDebug("after-send");
  const excludedSrcs = await mergeAfterSendSrcs(beforeSrcs);
  setStatus("已发送，正在等待豆包生成设定图…");
  return { sent: true, beforeSrcs: excludedSrcs, needClickSend: false, sniffFrom };
}

async function collectVisibleImageSrcs() {
  const images = (await execPage(doubao.listContentImages(), [], 5000, true)) || [];
  return images.map((item) => item.src).filter(Boolean);
}

async function mergeAfterSendSrcs(beforeSrcs, timeoutMs = 3500) {
  const merged = new Set(beforeSrcs || []);
  const initial = merged.size;
  const started = Date.now();
  let sawNew = false;
  while (Date.now() - started < timeoutMs) {
    const srcs = await collectVisibleImageSrcs();
    for (const src of srcs) {
      if (!merged.has(src)) {
        merged.add(src);
        sawNew = true;
      }
    }
    if (sawNew) {
      await sleep(350);
      for (const src of await collectVisibleImageSrcs()) merged.add(src);
      break;
    }
    await sleep(250);
  }
  for (const src of await collectVisibleImageSrcs()) merged.add(src);
  const list = [...merged];
  lastExcludedSrcs = list;
  const added = list.length - initial;
  if (added > 0) log(`发送后已把当前对话里的 ${added} 张图片列入排除，避免把上传的参考图当成设定图。`);
  else log("发送后暂未看到新的用户消息图片，将继续按发送前的列表排除，并等待豆包生成新图。");
  return list;
}

async function saveImageToFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (typeof src === "string" && src.startsWith("data:image/")) {
    const base64 = src.split(",", 2)[1];
    fs.writeFileSync(dest, Buffer.from(base64, "base64"));
    return dest;
  }
  const dataUrl = await execPage(doubao.imageToDataUrl(src), null);
  if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
    const base64 = dataUrl.split(",", 2)[1];
    fs.writeFileSync(dest, Buffer.from(base64, "base64"));
    return dest;
  }
  if (!src || src.startsWith("blob:")) {
    throw new Error("无法读取生成图，请在豆包图片上用下载按钮，应用会拦截并保存到当前视频所在文件夹。");
  }
  await new Promise((resolve, reject) => {
    const request = net.request({ method: "GET", url: src, session: doubaoSession() });
    const chunks = [];
    request.on("response", (response) => {
      if (response.statusCode >= 400) {
        reject(new Error(`下载生成图失败 HTTP ${response.statusCode}`));
        return;
      }
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        try {
          fs.writeFileSync(dest, Buffer.concat(chunks));
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });
    request.on("error", reject);
    request.end();
  });
  return dest;
}

function listSheetCandidates(gen, picked) {
  const list = [];
  const push = (item) => {
    if (!item) return;
    if (Array.isArray(item)) {
      item.forEach(push);
      return;
    }
    if (item.src) list.push(item);
  };
  push(gen && gen.images);
  push(gen && gen.image);
  push(picked);
  const seen = new Set();
  return list.filter((item) => {
    if (!item.src || !item.complete || seen.has(item.src)) return false;
    seen.add(item.src);
    return true;
  });
}

async function captureLatestSheet(beforeSrcs = [], options = {}) {
  if (!uiState.sheetPath) throw new Error("还不知道应该保存到哪里，请先处理一个视频。");
  const excludedSrcs = [...new Set([...(beforeSrcs || []), ...lastExcludedSrcs])];
  const minWait = options.minWait ?? 8000;
  const timeout = options.timeout ?? (options.wait ? GENERATE_TIMEOUT_MS : 2000);
  const start = Date.now();
  const sniffFrom = options.sniffFrom || start;
  if (options.wait) await sleep(Math.max(minWait, 8000));
  let found = null;
  let sawThinking = false;
  let loggedThinkingExtend = false;
  while (true) {
    const elapsed = Date.now() - start;
    const gen = (await execPage(doubao.generationStatus(excludedSrcs, 800), null, 4000, true)) || {};
    if (gen.thinking) {
      sawThinking = true;
      setStatus("豆包正在生成设定图，等它回复完成后再保存…");
      found = null;
      if (elapsed >= THINKING_MAX_MS) {
        log("豆包仍在生成，但已达到最长等待时间。");
        break;
      }
      if (elapsed >= timeout && !loggedThinkingExtend) {
        loggedThinkingExtend = true;
        log("豆包仍在思考或生成中，继续等待它回复完成，不会按常规超时停止。");
      }
      await sleep(1500);
      continue;
    }
    const picked = await execPage(doubao.pickBestNewImage(excludedSrcs, 800), null, 4000, true);
    const candidates = listSheetCandidates(gen, picked);
    if (candidates.length) log(`发现 ${candidates.length} 张候选图，将逐张核对，排除参考帧后再保存。`);
    for (const candidate of candidates) {
      try {
        const tmpPath = tempImagePath("candidate");
        await saveImageToFile(candidate.src, tmpPath);
        if (!isPlausibleSheet(tmpPath) || isReferenceImage(tmpPath)) {
          logRejectedSheet(tmpPath);
          discardTemp(tmpPath);
          continue;
        }
        if (options.wait && !gen.ready && Date.now() - start < 20000) {
          log("豆包可能还在生成，暂不保存，继续等待回复。");
          discardTemp(tmpPath);
          found = null;
          break;
        }
        promoteTempSheet(tmpPath, uiState.sheetPath);
        found = candidate;
        break;
      } catch (err) {
        log(`读取候选图失败：${err.message}`);
      }
    }
    if (found) break;
    if (options.wait && Date.now() - start >= 20000) {
      const sniffed = await downloadSniffedImage(sniffFrom, uiState.sheetPath);
      if (sniffed && isPlausibleSheet(uiState.sheetPath) && !isReferenceImage(uiState.sheetPath) && !gen.thinking && (sawThinking || Date.now() - start >= 30000)) {
        log(`已保存设定图：${uiState.sheetPath}`);
        setStatus("已保存角色设定图");
        emit("saved", { sheetPath: uiState.sheetPath });
        await afterSheetSaved(uiState.sheetPath);
        return uiState.sheetPath;
      }
    }
    if (!options.wait) break;
    if (Date.now() - start >= timeout && !gen.thinking) break;
    await sleep(2000);
  }
  if (!found || !found.src) {
    await captureDoubaoDebug("capture-timeout");
    throw new Error(options.wait ? "等待超时，未检测到新的生成图。生成完成后请点「保存最新生成图」。" : "当前页面还没有可保存的生成图。");
  }
  if (!isPlausibleSheet(uiState.sheetPath) || isReferenceImage(uiState.sheetPath)) {
    await captureDoubaoDebug("capture-not-sheet");
    throw new Error("检测到的图不是豆包生成的设定图，已停止保存。生成完成后请点「保存最新生成图」。");
  }
  log(`已保存设定图：${uiState.sheetPath}`);
  setStatus("已保存角色设定图");
  emit("saved", { sheetPath: uiState.sheetPath });
  await afterSheetSaved(uiState.sheetPath);
  return uiState.sheetPath;
}


async function collectDouyinCookies() {
  const sess = session.fromPartition("persist:douyin");
  const list = await sess.cookies.get({});
  const collected = {};
  for (const cookie of list) {
    const domain = String(cookie.domain || "");
    if (!/douyin|iesdouyin|snssdk|aweme/i.test(domain)) continue;
    if (cookie.name && cookie.value) collected[cookie.name] = cookie.value;
  }
  return collected;
}

function applyDouyinCookieStatus(status, { quiet } = {}) {
  uiState.douyinCookies = status;
  uiState.douyinLoggedIn = !!status.ok;
  if (status.ok) {
    if (!quiet) log("已保存抖音登录信息，可以粘贴链接下载。");
    setStatus("已保存抖音登录");
  } else if (!quiet) {
    log("还没有检测到抖音登录。请确认弹出窗口里已经登录成功。");
    setStatus("尚未获取到抖音登录信息");
  }
}

async function saveDouyinCookies({ quiet } = {}) {
  const collected = await collectDouyinCookies();
  const preview = downloader.cookieStatus(collected);
  if (!preview.ok && !preview.hasCookies) {
    applyDouyinCookieStatus(preview, { quiet });
    return snapshot();
  }
  const status = downloader.writeCookies(collected);
  applyDouyinCookieStatus(status, { quiet: quiet && !status.ok });
  if (status.ok && pendingDownloadUrl && !busy) {
    const url = pendingDownloadUrl;
    pendingDownloadUrl = "";
    if (douyinWindow && !douyinWindow.isDestroyed()) {
      douyinWindow.close();
    }
    log("登录已保存，开始下载刚才的链接。");
    return downloadAndProcess(url);
  }
  return snapshot();
}

function scheduleSaveDouyinCookies() {
  clearTimeout(douyinSaveTimer);
  douyinSaveTimer = setTimeout(() => {
    saveDouyinCookies({ quiet: true }).catch((err) => log(`保存抖音登录失败：${err.message}`));
  }, 800);
}

function installDouyinCookieWatcher() {
  if (douyinCookieWatchInstalled) return;
  douyinCookieWatchInstalled = true;
  const sess = session.fromPartition("persist:douyin");
  sess.cookies.on("changed", (_event, cookie, _cause, removed) => {
    if (removed || !cookie || !cookie.name) return;
    if (!/douyin|iesdouyin|snssdk|aweme/i.test(String(cookie.domain || ""))) return;
    scheduleSaveDouyinCookies();
  });
}

function openDouyinLogin() {
  installDouyinCookieWatcher();
  if (douyinWindow && !douyinWindow.isDestroyed()) {
    douyinWindow.focus();
    saveDouyinCookies({ quiet: true }).catch(() => {});
    return snapshot();
  }
  douyinWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    title: "登录抖音（官方网页）— 登录成功后会自动保存，可直接关闭",
    autoHideMenuBar: true,
    webPreferences: {
      partition: "persist:douyin",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  douyinWindow.webContents.setUserAgent(CHROME_UA);
  douyinWindow.loadURL("https://www.douyin.com/");
  douyinWindow.webContents.on("did-finish-load", () => {
    scheduleSaveDouyinCookies();
  });
  douyinWindow.on("closed", () => {
    douyinWindow = null;
    saveDouyinCookies({ quiet: false }).catch(() => {});
  });
  log("已打开官方抖音页面。请在弹出窗口中登录，登录成功后会自动保存，不必再找「保存抖音登录」。");
  setStatus("请在弹出的抖音页面登录，成功后会自动保存");
  return snapshot();
}

async function ensureDouyinLogin() {
  if (!downloader.cookieStatus().ok) {
    await saveDouyinCookies({ quiet: true });
  }
  if (!downloader.cookieStatus().ok) {
    openDouyinLogin();
    throw new Error("请先登录抖音。登录成功后会自动保存，然后再解析主页或下载。");
  }
}

async function scanHomepage(url) {
  if (busy) throw new Error("正在处理另一个任务，请稍候。");
  await ensureDouyinLogin();
  busy = true;
  emit("status");
  try {
    setStatus("正在解析主页…");
    log(`开始解析主页：${String(url || "").trim()}`);
    const result = await profile.scanProfile(url, { onLog: (line) => log(line) });
    uiState.profileItems = result.items || [];
    uiState.profileNickname = result.nickname || "";
    const videos = uiState.profileItems.filter((item) => item.type === "视频").length;
    const galleries = uiState.profileItems.length - videos;
    log(`主页解析完成：${result.nickname || "用户"}，视频 ${videos}，图文 ${galleries}`);
    setStatus(`解析完成，共 ${uiState.profileItems.length} 条`);
    return snapshot();
  } finally {
    busy = false;
    emit("status");
  }
}

async function batchDownloadAndSheets(rawItems) {
  if (busy) throw new Error("正在处理另一个任务，请稍候。");
  const items = (Array.isArray(rawItems) ? rawItems : []).filter((item) => item && item.aweme_id);
  if (!items.length) throw new Error("请至少勾选一个作品。");
  await ensureDouyinLogin();
  batchCancel = false;
  busy = true;
  uiState.batchRunning = true;
  emit("status");
  let downloaded = 0;
  let sheets = 0;
  let failed = 0;
  try {
    for (let index = 0; index < items.length; index += 1) {
      if (batchCancel) {
        log("已停止批量任务。");
        break;
      }
      const item = items[index];
      const page = profile.workPageUrl(item);
      const label = `${index + 1}/${items.length} ${item.type || ""} ${item.title || item.aweme_id}`;
      if (!page) {
        failed += 1;
        log(`跳过无效作品：${label}`);
        continue;
      }
      setStatus(`批量下载 ${label}`);
      log(`开始 ${label}`);
      try {
        const result = await downloader.downloadUrl(page, { onLog: (line) => log(line) });
        downloaded += 1;
        if (batchCancel) {
          log("已停止批量任务。");
          break;
        }
        if (item.type === "图文" || result.gallery || !result.videoPath) {
          log(`图文已下载，不生成设定图：${item.aweme_id}`);
          continue;
        }
        setStatus(`批量出设定图 ${label}`);
        await processVideo(result.videoPath, { alreadyBusy: true });
        sheets += 1;
      } catch (err) {
        if (batchCancel) {
          log(`已停止批量任务：${err.message}`);
          break;
        }
        failed += 1;
        log(`第 ${index + 1} 条失败（${item.aweme_id}）：${err.message}`);
      }
    }
    setStatus(`批量结束：下载 ${downloaded}，设定图 ${sheets}，失败 ${failed}${batchCancel ? "，已停止" : ""}`);
  } finally {
    busy = false;
    uiState.batchRunning = false;
    batchCancel = false;
    emit("status");
  }
  return snapshot();
}

function addQueueLinks(text) {
  const urls = parseLinkLines(text, downloader.extractDouyinUrl);
  if (!urls.length) throw new Error("没有找到有效的抖音链接。一行一条，可以是作品链接或短链接。");
  const added = linkQueue.add(urls);
  log(`已加入队列 ${added.length} 条`);
  return snapshot();
}

function removeQueueItem(id) {
  if (!linkQueue.removeWaiting(id)) throw new Error("只能移除还在等待的任务。");
  return snapshot();
}

function clearFinishedQueue() {
  linkQueue.clearFinished();
  return snapshot();
}

async function startQueue() {
  if (uiState.queueRunning) return snapshot();
  if (busy) throw new Error("正在处理另一个任务，请稍候。");
  if (!linkQueue.nextWaiting()) throw new Error("队列里没有等待中的链接。");
  await ensureDouyinLogin();
  queueStop = false;
  busy = true;
  uiState.queueRunning = true;
  emit("status");
  let done = 0;
  let failed = 0;
  try {
    await runSerial(linkQueue, {
      isStopped: () => queueStop,
      processItem: async (item) => {
        const waiting = linkQueue.items.filter((entry) => entry.status === "waiting").length;
        setStatus(`队列处理中：${item.url}（后面还有 ${waiting} 条）`);
        log(`队列开始：${item.url}`);
        emit("status");
        try {
          const result = await downloader.downloadUrl(item.url, { onLog: (line) => log(line) });
          if (result.gallery || !result.videoPath) {
            log(`图文已下载，不生成设定图：${item.url}`);
            done += 1;
            return;
          }
          setStatus(`队列出设定图：${result.videoPath}`);
          await processVideo(result.videoPath, { alreadyBusy: true });
          done += 1;
        } catch (err) {
          failed += 1;
          throw err;
        }
      },
    });
    setStatus(queueStop ? `队列已停止。本轮完成 ${done}，失败 ${failed}` : `队列已完成。完成 ${done}，失败 ${failed}`);
  } finally {
    busy = false;
    uiState.queueRunning = false;
    queueStop = false;
    emit("status");
  }
  return snapshot();
}

function stopQueue() {
  if (!uiState.queueRunning) return snapshot();
  queueStop = true;
  setStatus("正在停止队列，当前这条会做完，后面的不再开始");
  log("收到停止队列请求。");
  return snapshot();
}

function stopBatch() {
  if (!uiState.batchRunning) return snapshot();
  batchCancel = true;
  downloader.abortDownload();
  setStatus("正在停止批量任务，当前这条结束后不再继续");
  log("收到停止请求。");
  return snapshot();
}

async function downloadAndProcess(url) {
  if (busy) throw new Error("正在处理另一个任务，请稍候。");
  const trimmed = String(url || "").trim();
  const target = downloader.extractDouyinUrl(trimmed);
  if (!target) throw new Error("请粘贴有效的抖音链接。分享口令里需要包含 v.douyin.com 或 douyin.com 地址。");
  uiState.url = target;

  if (!downloader.cookieStatus().ok) {
    await saveDouyinCookies({ quiet: true });
  }
  if (!downloader.cookieStatus().ok) {
    pendingDownloadUrl = target;
    openDouyinLogin();
    setStatus("请在弹出的抖音页面登录，成功后会自动开始下载");
    return snapshot();
  }

  busy = true;
  emit("status");
  try {
    setStatus("正在下载抖音视频…");
    log(`开始下载：${trimmed}`);
    const result = await downloader.downloadUrl(target, {
      onLog: (line) => log(line),
    });
    log(`下载完成：${result.videoPath}`);
    return await processVideo(result.videoPath, { alreadyBusy: true });
  } finally {
    busy = false;
    emit("status");
  }
}

async function processVideo(videoPath, options = {}) {
  const alreadyBusy = !!options.alreadyBusy;
  if (busy && !alreadyBusy) throw new Error("正在处理另一个视频，请稍候。");
  if (!alreadyBusy) {
    busy = true;
    emit("status");
  }
  try {
    const relocated = python.relocateVideoIntoDateLayer(videoPath);
    if (relocated) videoPath = relocated;
    uiState.videoPath = videoPath;
    uiState.frames = [];
    uiState.framesDir = "";
    uiState.uploadedFrames = [];
    uiState.sheetPath = python.sheetPathFor(videoPath);
    log(`设定图将保存到该视频目录：${uiState.sheetPath}`);
    setStatus("正在从视频中抽取人物帧…");
    log(`开始抽帧：${videoPath}`);
    const result = await python.extractFrames(videoPath);
    const frames = python.rankedFrames(result);
    if (!frames.length) throw new Error(result.error || "没有抽出可用的人物帧");
    uiState.frames = frames;
    uiState.framesDir = result.frames_dir || "";
    log(`已选出 ${frames.length} 张参考帧。`);
    emit("frames");

    const sendResult = await sendToDoubao();
    if (sendResult.sent) {
      try {
        await captureLatestSheet(sendResult.beforeSrcs, { wait: true, sniffFrom: sendResult.sniffFrom });
        if (watcher) watcher.mark(videoPath, { sheet: uiState.sheetPath, ok: true });
      } catch (err) {
        log(err.message);
        setStatus("设定图可能已生成，请确认后点「保存最新生成图」");
        if (watcher) watcher.mark(videoPath, { sheet: null, ok: false, error: err.message });
      }
    } else if (watcher) {
      watcher.mark(videoPath, { sheet: null, ok: false, error: "waiting-for-send" });
    }
    return snapshot();
  } finally {
    if (!alreadyBusy) {
      busy = false;
      emit("status");
    }
  }
}

function defaultWatchDir() {
  const cfg = python.loadProjectConfig();
  if (cfg.watch_dir) return cfg.watch_dir;
  const home = app.getPath("home");
  const candidate = path.join(home, "Downloads", "小土豆");
  return fs.existsSync(candidate) ? candidate : path.join(home, "Downloads");
}

function startWatcher() {
  stopWatcher();
  const watchDir = uiState.watchDir || defaultWatchDir();
  uiState.watchDir = watchDir;
  if (!fs.existsSync(watchDir)) fs.mkdirSync(watchDir, { recursive: true });
  const statePath = path.join(python.projectRoot(), ".state", "electron-processed.json");
  watcher = createWatcher({
    watchDir,
    statePath,
    stableMs: 6000,
    pollMs: 3000,
    shouldSkip: () => busy,
    onReady: async (video) => {
      log(`发现已下载完成的视频：${video}`);
      try {
        await processVideo(video);
      } catch (err) {
        log(`自动处理失败：${err.message}`);
        setStatus(`自动处理失败：${err.message}`);
      }
    },
  });
  watcher.start();
  uiState.watching = true;
  log(`开始监听：${watchDir}`);
  setStatus(`正在监听 ${watchDir}`);
}

function stopWatcher() {
  if (watcher) {
    watcher.stop();
    watcher = null;
  }
  uiState.watching = false;
}

let lastDedupKey = "";
let dedupRunning = false;

async function afterSheetSaved(sheetPath, { throwOnError } = {}) {
  const dest = sheetPath || uiState.sheetPath;
  if (!dest || !fs.existsSync(dest) || fs.statSync(dest).size <= 0) return;
  if (!dedup.canGenerate({
    videoPath: uiState.videoPath,
    sheetPath: dest,
    frames: uiState.frames,
  })) {
    log("设定图已保存，但还缺少视频封面或人物图，暂未生成去重截图。");
    return;
  }
  const stat = fs.statSync(dest);
  const key = `${dest}:${stat.size}:${stat.mtimeMs}`;
  if (key === lastDedupKey) return;
  if (dedupRunning) return;
  lastDedupKey = key;
  dedupRunning = true;
  try {
    setStatus("正在生成去重截图…");
    const result = await dedup.generate({
      videoPath: uiState.videoPath,
      sheetPath: dest,
      frames: uiState.frames,
      onLog: log,
    });
    setStatus(`已生成 ${result.files.length} 张去重截图`);
    emit("dedup", { files: result.files, dir: result.dir });
  } catch (err) {
    lastDedupKey = "";
    log(`生成去重截图失败：${err.message}`);
    setStatus("设定图已保存，去重截图未生成，可点「生成去重截图」重试");
    if (throwOnError) throw err;
  } finally {
    dedupRunning = false;
  }
}

function registerIpc() {
  ipcMain.handle("get-state", async () => {
    await refreshLogin();
    return snapshot();
  });
  ipcMain.handle("choose-video", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择已下载的视频",
      defaultPath: uiState.watchDir || defaultWatchDir(),
      properties: ["openFile"],
      filters: [{ name: "视频", extensions: ["mp4", "mov", "mkv", "webm", "avi"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  ipcMain.handle("process-video", async (_event, videoPath) => processVideo(videoPath));
  ipcMain.handle("send-to-doubao", async () => sendToDoubao().then(async (result) => {
    if (result.sent) {
      try {
        await captureLatestSheet(result.beforeSrcs, { wait: true });
      } catch (err) {
        log(err.message);
        setStatus("设定图可能已生成，请确认后点「保存最新生成图」");
      }
    }
    return snapshot();
  }));
  ipcMain.handle("save-latest", async () => {
    await captureLatestSheet([], { wait: false, timeout: 2000, minWait: 0 });
    return snapshot();
  });
  ipcMain.handle("generate-dedup", async () => {
    lastDedupKey = "";
    await afterSheetSaved(uiState.sheetPath, { throwOnError: true });
    return snapshot();
  });
  ipcMain.handle("set-watching", async (_event, enabled) => {
    if (enabled) startWatcher();
    else {
      stopWatcher();
      log("已停止监听。");
      setStatus(uiState.loggedIn ? "已停止监听" : "请在右侧登录豆包");
    }
    return snapshot();
  });
  ipcMain.handle("set-prompt", async (_event, prompt) => {
    uiState.prompt = String(prompt || DEFAULT_PROMPT);
    return snapshot();
  });
  ipcMain.handle("set-auto-send", async (_event, enabled) => {
    uiState.autoSend = !!enabled;
    return snapshot();
  });
  ipcMain.handle("set-attach-all", async (_event, enabled) => {
    uiState.attachAll = !!enabled;
    return snapshot();
  });
  ipcMain.handle("reload-doubao", async () => {
    if (doubaoView) doubaoView.webContents.loadURL(DOUBAO_URL);
    return snapshot();
  });
  ipcMain.handle("download-url", async (_event, url) => downloadAndProcess(url));
  ipcMain.handle("scan-homepage", async (_event, url) => scanHomepage(url));
  ipcMain.handle("batch-download", async (_event, items) => batchDownloadAndSheets(items));
  ipcMain.handle("stop-batch", async () => stopBatch());
  ipcMain.handle("queue-add", async (_event, text) => addQueueLinks(text));
  ipcMain.handle("queue-remove", async (_event, id) => removeQueueItem(id));
  ipcMain.handle("queue-clear-finished", async () => clearFinishedQueue());
  ipcMain.handle("queue-start", async () => startQueue());
  ipcMain.handle("queue-stop", async () => stopQueue());
  ipcMain.handle("login-douyin", async () => openDouyinLogin());
  ipcMain.handle("save-douyin-login", async () => saveDouyinCookies());
  ipcMain.handle("open-output-folder", async () => {
    if (uiState.videoPath) {
      const oldDir = path.resolve(path.dirname(uiState.videoPath));
      const relocated = python.relocateVideoIntoDateLayer(uiState.videoPath);
      if (relocated && path.resolve(relocated) !== path.resolve(uiState.videoPath)) {
        uiState.videoPath = relocated;
        if (uiState.sheetPath && path.resolve(path.dirname(uiState.sheetPath)) === oldDir) {
          uiState.sheetPath = path.join(path.dirname(relocated), path.basename(uiState.sheetPath));
        }
      }
    }
    const dir = python.outputDirFor({
      videoPath: uiState.videoPath,
      sheetPath: uiState.sheetPath,
    });
    fs.mkdirSync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error(`无法打开生成目录：${error}`);
    log(`已打开生成目录：${dir}`);
    return snapshot();
  });
}

app.setName("角色设定图");
function autoProcessVideoPath() {
  const fromEnv = String(process.env.CS_PROCESS_VIDEO || "").trim();
  if (fromEnv) return fromEnv;
  const args = process.argv.slice(1);
  const eq = args.find((item) => item.startsWith("--process-video="));
  if (eq) return eq.slice("--process-video=".length).trim();
  const index = args.findIndex((item) => item === "--process-video");
  if (index >= 0) return String(args[index + 1] || "").trim();
  return "";
}

function shouldQuitAfterProcess() {
  return process.argv.includes("--quit-after") || process.env.CS_QUIT_AFTER === "1";
}

async function captureDoubaoDebug(label) {
  const dir = path.join(python.projectRoot(), "logs");
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    at: new Date().toISOString(),
    label,
    url: doubaoView && !doubaoView.webContents.isDestroyed() ? doubaoView.webContents.getURL() : "",
    title: doubaoView && !doubaoView.webContents.isDestroyed() ? doubaoView.webContents.getTitle() : "",
  };
  try {
    if (doubaoView && !doubaoView.webContents.isDestroyed()) {
      const image = await doubaoView.webContents.capturePage();
      if (!image.isEmpty()) {
        const png = path.join(dir, `doubao-view-${label}.png`);
        fs.writeFileSync(png, image.toPNG());
        meta.screenshot = png;
      }
    }
  } catch (err) {
    meta.captureError = err.message;
  }
  fs.appendFileSync(path.join(dir, "auto-debug.jsonl"), JSON.stringify(meta) + "\n", "utf8");
  return meta;
}

const REF_THUMB_SIZE = 64;
const REF_MEAN_DIFF_MAX = 8;

function guessedImageExt(nameOrMime) {
  const text = String(nameOrMime || "").toLowerCase();
  if (text.includes("jpeg") || text.includes(".jpg") || text.includes(".jpeg")) return ".jpg";
  if (text.includes("webp") || text.includes(".webp")) return ".webp";
  return ".png";
}

function tempImagePath(prefix, ext = ".png") {
  const dir = path.join(python.projectRoot(), "logs", "download-tmp");
  fs.mkdirSync(dir, { recursive: true });
  const safeExt = ext && ext.startsWith(".") ? ext : `.${ext || "png"}`;
  return path.join(dir, `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}${safeExt}`);
}

function discardTemp(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

function promoteTempSheet(tmpPath, dest) {
  if (!tmpPath || !fs.existsSync(tmpPath)) throw new Error("临时设定图不存在");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(tmpPath, dest);
  discardTemp(tmpPath);
  return dest;
}

function rgbThumbnail(filePath, size = REF_THUMB_SIZE) {
  const img = nativeImage.createFromPath(filePath);
  if (!img || img.isEmpty()) return null;
  const resized = img.resize({ width: size, height: size, quality: "better" });
  const bitmap = resized.toBitmap();
  const pixels = size * size;
  if (!bitmap || bitmap.length < pixels * 4) return null;
  const rgb = Buffer.alloc(pixels * 3);
  for (let i = 0; i < pixels; i += 1) {
    const o = i * 4;
    rgb[i * 3] = bitmap[o + 2];
    rgb[i * 3 + 1] = bitmap[o + 1];
    rgb[i * 3 + 2] = bitmap[o];
  }
  return rgb;
}

function meanAbsDiff(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function referenceFilePaths() {
  const paths = [];
  const seen = new Set();
  const add = (filePath) => {
    if (!filePath) return;
    const resolved = path.resolve(String(filePath));
    if (seen.has(resolved) || !fs.existsSync(resolved)) return;
    seen.add(resolved);
    paths.push(resolved);
  };
  for (const frame of uiState.uploadedFrames || []) add(frame);
  for (const frame of uiState.frames || []) add(frame);
  return paths;
}

function referenceMatch(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const resolved = path.resolve(filePath);
  const candidate = rgbThumbnail(resolved);
  if (!candidate) return null;
  let best = null;
  for (const frame of referenceFilePaths()) {
    if (frame === resolved) continue;
    const ref = rgbThumbnail(frame);
    if (!ref) continue;
    const diff = meanAbsDiff(candidate, ref);
    if (diff < REF_MEAN_DIFF_MAX && (!best || diff < best.diff)) best = { frame, diff };
  }
  return best;
}

function thumbnailBuffer(filePath) {
  const img = nativeImage.createFromPath(filePath);
  if (img.isEmpty()) return null;
  return img.resize({ width: 48, height: 48, quality: "better" }).toPNG();
}

function isReferenceImage(filePath) {
  return !!referenceMatch(filePath);
}

function isPlausibleSheet(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  const bytes = fs.statSync(filePath).size;
  if (bytes < 150000) return false;
  const img = nativeImage.createFromPath(filePath);
  if (img.isEmpty()) return false;
  const size = img.getSize();
  const longSide = Math.max(size.width, size.height);
  const shortSide = Math.min(size.width, size.height);
  if (longSide < 800 || shortSide < 500) return false;
  return !isReferenceImage(filePath);
}

function logRejectedSheet(filePath, prefix) {
  const hit = referenceMatch(filePath);
  if (hit) {
    log(`${prefix || "检测到候选图与参考帧相同"}（与 ${path.basename(hit.frame)} 的缩略图平均色差 ${hit.diff.toFixed(2)}），已排除，继续等待豆包回复。`);
    return;
  }
  log(`${prefix || "检测到保存的不是完整设定图"}，继续等待豆包回复。`);
}

function writeProcessLog(data) {
  const file = path.join(python.projectRoot(), "logs", "last-process.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sheetPath = data.sheetPath || uiState.sheetPath || "";
  const sheetExists = !!(sheetPath && fs.existsSync(sheetPath));
  const payload = {
    at: new Date().toISOString(),
    loggedIn: !!uiState.loggedIn,
    douyinLoggedIn: !!uiState.douyinLoggedIn,
    status: uiState.status,
    frames: uiState.frames,
    framesDir: uiState.framesDir,
    sheetPath,
    sheetExists,
    sheetBytes: sheetExists ? fs.statSync(sheetPath).size : 0,
    logs: uiState.logs.slice(-40),
    ...data,
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
  return file;
}

async function runAutoProcessIfRequested() {
  const videoPath = autoProcessVideoPath();
  if (!videoPath) return;
  await captureDoubaoDebug("start");
  writeProcessLog({ phase: "waiting-login", videoPath, doubaoUrl: doubaoView ? doubaoView.webContents.getURL() : "" });
  log(`自动处理视频：${videoPath}`);
  const ready = await waitFor(async () => {
    const inspect = await execPage(doubao.inspectLogin(), null, 5000, true);
    const url = doubaoView ? doubaoView.webContents.getURL() : "";
    const title = doubaoView ? doubaoView.webContents.getTitle() : "";
    const loggedIn = !!(inspect && inspect.loggedIn) || looksLikeDoubaoLoggedIn(url, title);
    uiState.loggedIn = loggedIn;
    uiState.needsLogin = !loggedIn;
    writeProcessLog({
      phase: loggedIn ? "logged-in" : "waiting-login",
      videoPath,
      doubaoUrl: url,
      doubaoTitle: title,
      inspect: inspect || null,
    });
    if (loggedIn) {
      emit("status");
      return true;
    }
    return false;
  }, 90000, 2000);
  if (!ready) {
    const debug = await captureDoubaoDebug("login-timeout");
    const error = "自动处理失败：等待豆包登录超时。";
    log(error);
    log(`豆包页面：${debug.url || "未知"} ${debug.title || ""}`);
    writeProcessLog({ phase: "error", ok: false, error, videoPath, doubaoUrl: debug.url, doubaoTitle: debug.title, screenshot: debug.screenshot || "" });
    if (shouldQuitAfterProcess()) app.quit();
    return;
  }
  try {
    await processVideo(videoPath);
    const sheetPath = uiState.sheetPath;
    const ok = !!(sheetPath && fs.existsSync(sheetPath) && fs.statSync(sheetPath).size > 0);
    writeProcessLog({
      phase: ok ? "done" : "incomplete",
      ok,
      error: ok ? "" : (uiState.status || "设定图尚未保存"),
      videoPath,
      sheetPath,
    });
  } catch (err) {
    log(`自动处理失败：${err.message}`);
    writeProcessLog({ phase: "error", ok: false, error: err.message, videoPath });
  }
  if (shouldQuitAfterProcess()) {
    setTimeout(() => app.quit(), 1500);
  }
}

app.whenReady().then(() => {
  let movedDownloads = [];
  try {
    movedDownloads = python.migrateDownloadTree();
  } catch (err) {
    console.warn("migrate downloads", err);
  }
  uiState.watchDir = defaultWatchDir();
  installDouyinCookieWatcher();
  registerIpc();
  createWindow();
  if (movedDownloads.length) log(`已按日期整理 ${movedDownloads.length} 个作品目录`);
  saveDouyinCookies({ quiet: true }).catch(() => {});
  setTimeout(() => {
    runAutoProcessIfRequested().catch((err) => {
      log(`自动处理失败：${err.message}`);
      writeProcessLog({ phase: "error", ok: false, error: err.message });
      if (shouldQuitAfterProcess()) app.quit();
    });
  }, 2500);
  setInterval(() => {
    refreshLogin().catch(() => {});
  }, 4000);
});

app.on("window-all-closed", () => {
  stopWatcher();
  app.quit();
});

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/doubao\.com|douyin\.com|bytedance\.com|feishu\.cn|iesdouyin\.com|passport/i.test(url)) {
      return { action: "allow" };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });
});
