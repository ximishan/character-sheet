"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { workPageUrl, filterWorks } = require("./profile");

test("homepage items become video or note links", () => {
  assert.equal(
    workPageUrl({ aweme_id: "7714544820026445083", type: "视频" }),
    "https://www.douyin.com/video/7714544820026445083"
  );
  assert.equal(
    workPageUrl({ aweme_id: "7714544820026445083", type: "图文" }),
    "https://www.douyin.com/note/7714544820026445083"
  );
  assert.equal(workPageUrl({ aweme_id: "abc", type: "视频" }), "");
});

test("filters keep type, keyword, and likes", () => {
  const items = [
    { aweme_id: "1".repeat(19), type: "视频", title: "姬子真好看", digg_count: 10 },
    { aweme_id: "2".repeat(19), type: "图文", title: "另一条", digg_count: 3 },
  ];
  assert.deepEqual(filterWorks(items, { type: "图文" }).map((item) => item.type), ["图文"]);
  assert.equal(filterWorks(items, { keyword: "姬子" }).length, 1);
  assert.equal(filterWorks(items, { minLikes: 5 }).length, 1);
});
