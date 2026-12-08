"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  getState: () => ipcRenderer.invoke("get-state"),
  chooseVideo: () => ipcRenderer.invoke("choose-video"),
  processVideo: (videoPath) => ipcRenderer.invoke("process-video", videoPath),
  sendToDoubao: (payload) => ipcRenderer.invoke("send-to-doubao", payload),
  saveLatest: () => ipcRenderer.invoke("save-latest"),
  generateDedup: () => ipcRenderer.invoke("generate-dedup"),
  setWatching: (enabled) => ipcRenderer.invoke("set-watching", enabled),
  setPrompt: (prompt) => ipcRenderer.invoke("set-prompt", prompt),
  setAutoSend: (enabled) => ipcRenderer.invoke("set-auto-send", enabled),
  setAttachAll: (enabled) => ipcRenderer.invoke("set-attach-all", enabled),
  reloadDoubao: () => ipcRenderer.invoke("reload-doubao"),
  downloadUrl: (url) => ipcRenderer.invoke("download-url", url),
  scanHomepage: (url) => ipcRenderer.invoke("scan-homepage", url),
  batchDownload: (items) => ipcRenderer.invoke("batch-download", items),
  stopBatch: () => ipcRenderer.invoke("stop-batch"),
  queueAdd: (text) => ipcRenderer.invoke("queue-add", text),
  queueRemove: (id) => ipcRenderer.invoke("queue-remove", id),
  queueClearFinished: () => ipcRenderer.invoke("queue-clear-finished"),
  queueStart: () => ipcRenderer.invoke("queue-start"),
  queueStop: () => ipcRenderer.invoke("queue-stop"),
  loginDouyin: () => ipcRenderer.invoke("login-douyin"),
  saveDouyinLogin: () => ipcRenderer.invoke("save-douyin-login"),
  openOutputFolder: () => ipcRenderer.invoke("open-output-folder"),
  onEvent: (handler) => {
    const listener = (_event, data) => handler(data);
    ipcRenderer.on("ui-event", listener);
    return () => ipcRenderer.removeListener("ui-event", listener);
  },
});
