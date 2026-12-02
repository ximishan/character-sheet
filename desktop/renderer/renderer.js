function friendlyError(err) {
  let message = (err && err.message) || String(err || "出错了");
  message = message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, "");
  return message.trim() || "出错了";
}

const $ = (id) => document.getElementById(id);

const douyinBadge = $("douyinBadge");
const loginBadge = $("loginBadge");
const urlInput = $("urlInput");
const downloadBtn = $("downloadBtn");
const loginDouyinBtn = $("loginDouyinBtn");
const saveDouyinBtn = $("saveDouyinBtn");
const chooseBtn = $("chooseBtn");
const reloadBtn = $("reloadBtn");
const videoPath = $("videoPath");
const framesEl = $("frames");
const attachAll = $("attachAll");
const promptEl = $("prompt");
const autoSend = $("autoSend");
const sendBtn = $("sendBtn");
const saveBtn = $("saveBtn");
const dedupBtn = $("dedupBtn");
const openFolderBtn = $("openFolderBtn");
const statusEl = $("status");
const logEl = $("log");

function render(state) {
  if (!state) return;
  const douyinOk = !!(state.douyinLoggedIn || (state.douyinCookies && state.douyinCookies.ok));
  douyinBadge.textContent = douyinOk
    ? (state.douyinCookies && state.douyinCookies.hasSession ? "已保存抖音登录" : "已保存抖音 Cookie")
    : "尚未登录抖音";
  douyinBadge.className = "login " + (douyinOk ? "ok" : "wait");
  loginBadge.textContent = state.loggedIn ? "已登录豆包" : "请在右侧登录豆包";
  loginBadge.className = "login " + (state.loggedIn ? "ok" : "wait");
  videoPath.textContent = state.videoPath || "尚未选择或下载视频";
  attachAll.checked = !!state.attachAll;
  autoSend.checked = state.autoSend !== false;
  if (document.activeElement !== promptEl) promptEl.value = state.prompt || "";
  if (document.activeElement !== urlInput && state.url) urlInput.value = state.url;
  statusEl.textContent = state.status || "";
  renderFrames(state.framePreviews || []);
  logEl.textContent = (state.logs || []).join("\n");
  logEl.scrollTop = logEl.scrollHeight;
  const disabled = !!state.busy;
  downloadBtn.disabled = disabled;
  chooseBtn.disabled = disabled;
  loginDouyinBtn.disabled = disabled;
  saveDouyinBtn.disabled = disabled;
  sendBtn.disabled = disabled || !(state.frames && state.frames.length);
  saveBtn.disabled = !state.videoPath;
  dedupBtn.disabled = disabled || !state.canGenerateDedup;
}

function renderFrames(frames) {
  framesEl.innerHTML = "";
  if (!frames.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "还没有参考帧";
    framesEl.appendChild(empty);
    return;
  }
  for (const file of frames) {
    const img = document.createElement("img");
    img.src = file;
    img.alt = "参考帧";
    framesEl.appendChild(img);
  }
}

async function refresh() {
  render(await window.api.getState());
}

async function run(fn) {
  try {
    const state = await fn();
    if (state) render(state);
  } catch (err) {
    alert(friendlyError(err));
  }
}

downloadBtn.addEventListener("click", () => {
  run(() => window.api.downloadUrl(urlInput.value.trim()));
});

loginDouyinBtn.addEventListener("click", () => run(() => window.api.loginDouyin()));
saveDouyinBtn.addEventListener("click", () => run(() => window.api.saveDouyinLogin()));
chooseBtn.addEventListener("click", async () => {
  const file = await window.api.chooseVideo();
  if (!file) return;
  run(() => window.api.processVideo(file));
});
sendBtn.addEventListener("click", () => run(() => window.api.sendToDoubao()));
saveBtn.addEventListener("click", () => run(() => window.api.saveLatest()));
dedupBtn.addEventListener("click", () => run(() => window.api.generateDedup()));
openFolderBtn.addEventListener("click", () => run(() => window.api.openOutputFolder()));
reloadBtn.addEventListener("click", () => run(() => window.api.reloadDoubao()));
attachAll.addEventListener("change", () => window.api.setAttachAll(attachAll.checked));
autoSend.addEventListener("change", () => window.api.setAutoSend(autoSend.checked));

let promptTimer = null;
promptEl.addEventListener("input", () => {
  clearTimeout(promptTimer);
  promptTimer = setTimeout(() => window.api.setPrompt(promptEl.value), 250);
});

window.api.onEvent((data) => {
  if (data.state) render(data.state);
});

refresh().catch((err) => {
  statusEl.textContent = err.message || String(err);
});
