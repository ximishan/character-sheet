"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseLinkLines, createLinkQueue, runSerial } = require("./link-queue");

function extract(line) {
  const match = String(line || "").match(/https?:\/\/\S+/);
  return match ? match[0].replace(/[),.;]+$/, "") : "";
}

test("multiline paste keeps order and drops blanks and duplicates", () => {
  const text = [
    "看看 https://v.douyin.com/aaa/",
    "",
    "https://www.douyin.com/video/111",
    "https://v.douyin.com/aaa/",
    "不是链接",
    "https://www.douyin.com/note/222",
  ].join("\n");
  assert.deepEqual(parseLinkLines(text, extract), [
    "https://v.douyin.com/aaa/",
    "https://www.douyin.com/video/111",
    "https://www.douyin.com/note/222",
  ]);
});

test("queue appends waiting items and only removes waiting ones", () => {
  const queue = createLinkQueue();
  queue.add(["https://a", "https://b"]);
  queue.mark("1", "running");
  queue.add(["https://c"]);
  assert.deepEqual(queue.items.map((item) => item.url), ["https://a", "https://b", "https://c"]);
  assert.equal(queue.removeWaiting("1"), false);
  assert.equal(queue.removeWaiting("2"), true);
  assert.deepEqual(queue.items.map((item) => item.url), ["https://a", "https://c"]);
});

test("clear finished keeps waiting and running", () => {
  const queue = createLinkQueue();
  queue.add(["https://a", "https://b", "https://c", "https://d"]);
  queue.mark("1", "done");
  queue.mark("2", "failed", "网络错误");
  queue.mark("3", "running");
  queue.clearFinished();
  assert.deepEqual(
    queue.items.map((item) => [item.url, item.status]),
    [
      ["https://c", "running"],
      ["https://d", "waiting"],
    ]
  );
});

test("serial runner stops after the current item and continues after a failure", async () => {
  const queue = createLinkQueue();
  queue.add(["https://a", "https://b", "https://c"]);
  let stop = false;
  const ran = await runSerial(queue, {
    isStopped: () => stop,
    processItem: async (item) => {
      if (item.url === "https://a") stop = true;
      if (item.url === "https://b") throw new Error("这条失败");
    },
  });
  assert.deepEqual(ran, ["https://a"]);
  assert.equal(queue.items.find((item) => item.url === "https://b").status, "waiting");

  stop = false;
  const rest = await runSerial(queue, {
    isStopped: () => false,
    processItem: async (item) => {
      if (item.url === "https://b") throw new Error("这条失败");
    },
  });
  assert.deepEqual(rest, ["https://b", "https://c"]);
  assert.equal(queue.items.find((item) => item.url === "https://b").status, "failed");
  assert.match(queue.items.find((item) => item.url === "https://b").error, /这条失败/);
  assert.equal(queue.items.find((item) => item.url === "https://c").status, "done");
});
