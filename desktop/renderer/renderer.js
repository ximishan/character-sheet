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
const scanBtn = $("scanBtn");
const batchBtn = $("batchBtn");
const stopBatchBtn = $("stopBatchBtn");
const profileInput = $("profileInput");
const typeFilter = $("typeFilter");
const keywordFilter = $("keywordFilter");
const likesFilter = $("likesFilter");
const selectAll = $("selectAll");
const worksSummary = $("worksSummary");
const worksEl = $("works");
const statusEl = $("status");
const logEl = $("log");

let selectedIds = new Set();
let itemKey = "";
let filterKey = "";
let currentItems = [];

function visibleWorks(items) {
  const type = typeFilter.value || "全部";
  const keyword = keywordFilter.value.trim().toLowerCase();
  const minLikes = Number(likesFilter.value) || 0;
  return (items || []).filter((item) => {
    if (type !== "全部" && item.type !== type) return false;
    if (minLikes > 0 && Number(item.digg_count || 0) < minLikes) return false;
    if (keyword && !String(item.title || "").toLowerCase().includes(keyword)) return false;
    return true;
  });
}

function formatTime(seconds) {
  const value = Number(seconds) || 0;
  if (!value) return "";
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(value * 1000));
  const pick = (type) => (parts.find((part) => part.type === type) || {}).value || "";
  return `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}`;
}

function renderWorks(items) {
  currentItems = items || [];
  const nextItemKey = currentItems.map((item) => item.aweme_id).join(",");
  if (nextItemKey !== itemKey) {
    itemKey = nextItemKey;
    selectedIds = new Set(currentItems.map((item) => item.aweme_id));
    filterKey = "";
  }
  const nextFilter = [typeFilter.value, keywordFilter.value, likesFilter.value].join("|");
  const rows = visibleWorks(currentItems);
  const videos = rows.filter((item) => item.type === "视频").length;
  worksSummary.textContent = currentItems.length
    ? `显示 ${rows.length} / ${currentItems.length}｜视频 ${videos}｜图文 ${rows.length - videos}`
    : "尚未解析主页";
  selectAll.checked = rows.length > 0 && rows.every((item) => selectedIds.has(item.aweme_id));
  if (nextFilter === filterKey && worksEl.querySelector("tbody")) {
    worksEl.querySelectorAll("input[data-id]").forEach((box) => {
      box.checked = selectedIds.has(box.getAttribute("data-id"));
    });
    return;
  }
  filterKey = nextFilter;
  worksEl.innerHTML = "";
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = currentItems.length ? "没有符合筛选的作品" : "解析主页后在这里勾选作品";
    worksEl.appendChild(empty);
    return;
  }
  const table = document.createElement("table");
  table.innerHTML = "<thead><tr><th></th><th>类型</th><th>发布时间</th><th>标题 / 简介</th><th>赞</th><th>评</th><th>图</th><th>作品ID</th></tr></thead>";
  const body = document.createElement("tbody");
  for (const item of rows) {
    const row = document.createElement("tr");
    const check = document.createElement("td");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = selectedIds.has(item.aweme_id);
    box.setAttribute("data-id", item.aweme_id);
    box.addEventListener("change", () => {
      if (box.checked) selectedIds.add(item.aweme_id);
      else selectedIds.delete(item.aweme_id);
      selectAll.checked = rows.every((entry) => selectedIds.has(entry.aweme_id));
    });
    check.appendChild(box);
    row.appendChild(check);
    for (const text of [
      item.type || "",
      formatTime(item.create_time),
      item.title || "",
      String(item.digg_count || 0),
      String(item.comment_count || 0),
      String(item.image_count || 0),
      item.aweme_id || "",
    ]) {
      const cell = document.createElement("td");
      cell.textContent = text;
      if (text === item.title) cell.className = "title";
      row.appendChild(cell);
    }
    body.appendChild(row);
  }
  table.appendChild(body);
  worksEl.appendChild(table);
}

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
  scanBtn.disabled = disabled;
  batchBtn.disabled = disabled;
  stopBatchBtn.disabled = !state.batchRunning;
  renderWorks(state.profileItems || []);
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

scanBtn.addEventListener("click", () => {
  run(() => window.api.scanHomepage(profileInput.value.trim()));
});

batchBtn.addEventListener("click", () => {
  const chosen = visibleWorks(currentItems).filter((item) => selectedIds.has(item.aweme_id));
  run(() => window.api.batchDownload(chosen));
});

stopBatchBtn.addEventListener("click", () => run(() => window.api.stopBatch()));

function refreshWorks() {
  filterKey = "";
  renderWorks(currentItems);
}
typeFilter.addEventListener("change", refreshWorks);
keywordFilter.addEventListener("input", refreshWorks);
likesFilter.addEventListener("input", refreshWorks);
selectAll.addEventListener("change", () => {
  for (const item of visibleWorks(currentItems)) {
    if (selectAll.checked) selectedIds.add(item.aweme_id);
    else selectedIds.delete(item.aweme_id);
  }
  filterKey = "";
  renderWorks(currentItems);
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
