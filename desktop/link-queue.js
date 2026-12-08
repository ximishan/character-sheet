"use strict";

function parseLinkLines(text, extractUrl) {
  const extract = typeof extractUrl === "function" ? extractUrl : (value) => String(value || "").trim();
  const seen = new Set();
  const urls = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const url = extract(line);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

function createLinkQueue() {
  const items = [];
  let nextId = 1;
  return {
    items,
    add(urls) {
      const added = [];
      for (const url of urls || []) {
        const target = String(url || "").trim();
        if (!target) continue;
        const item = { id: String(nextId), url: target, status: "waiting", error: "" };
        nextId += 1;
        items.push(item);
        added.push(item);
      }
      return added;
    },
    removeWaiting(id) {
      const index = items.findIndex((item) => item.id === String(id) && item.status === "waiting");
      if (index < 0) return false;
      items.splice(index, 1);
      return true;
    },
    clearFinished() {
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const status = items[index].status;
        if (status === "done" || status === "failed") items.splice(index, 1);
      }
    },
    nextWaiting() {
      return items.find((item) => item.status === "waiting") || null;
    },
    mark(id, status, error) {
      const item = items.find((entry) => entry.id === String(id));
      if (!item) return null;
      item.status = status;
      item.error = error ? String(error).slice(0, 180) : "";
      return item;
    },
  };
}

async function runSerial(queue, { isStopped, processItem }) {
  const ran = [];
  while (!isStopped()) {
    const item = queue.nextWaiting();
    if (!item) break;
    queue.mark(item.id, "running", "");
    ran.push(item.url);
    try {
      await processItem(item);
      const current = queue.items.find((entry) => entry.id === item.id);
      if (current && current.status === "running") queue.mark(item.id, "done", "");
    } catch (err) {
      queue.mark(item.id, "failed", (err && err.message) || String(err));
    }
    if (isStopped()) break;
  }
  return ran;
}

module.exports = {
  parseLinkLines,
  createLinkQueue,
  runSerial,
};
