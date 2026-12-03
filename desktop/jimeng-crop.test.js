"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const electronRequire = Module.prototype.require;
Module.prototype.require = function patchedRequire(id) {
  if (id === "electron") {
    return { BrowserWindow: function BrowserWindow() {}, screen: {}, nativeImage: {} };
  }
  return electronRequire.apply(this, arguments);
};
const dedup = require("./jimeng-dedup");

const CANVAS_W = 996;
const CANVAS_H = 1240;
// Measured on a 996×1240 capture at 1.25× display scale.
const WHITE = { x0: 282, x1: 486, y0: 941, y1: 1169 };
const PLUS = { x0: 508, x1: 712, y0: 940, y1: 1169 };

function contains(outer, inner) {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function fakeCanvas(width, height, paint) {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    bitmap[i * 4] = 36;
    bitmap[i * 4 + 1] = 36;
    bitmap[i * 4 + 2] = 36;
    bitmap[i * 4 + 3] = 255;
  }
  const set = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    bitmap[i] = b;
    bitmap[i + 1] = g;
    bitmap[i + 2] = r;
  };
  const fill = (box, r, g, b) => {
    for (let y = box.y0; y <= box.y1; y += 1) {
      for (let x = box.x0; x <= box.x1; x += 1) set(x, y, r, g, b);
    }
  };
  if (paint) paint({ set, fill });
  return {
    getSize() {
      return { width, height };
    },
    toBitmap() {
      return bitmap;
    },
  };
}

function measuredCanvas() {
  return fakeCanvas(CANVAS_W, CANVAS_H, ({ fill }) => {
    // Bright cover-like pixels in the top half must not win the search.
    fill({ x0: 40, x1: 900, y0: 80, y1: 400 }, 240, 240, 240);
    fill(WHITE, 250, 250, 250);
    fill(PLUS, 53, 53, 53);
  });
}

test("character row is detected below the CSS slot and crops keep the feet", () => {
  const canvas = measuredCanvas();
  const row = dedup.findCharacterRow(canvas);
  assert.ok(row);
  assert.equal(row.x, WHITE.x0);
  assert.equal(row.y, PLUS.y0);
  assert.equal(row.width, PLUS.x1 - WHITE.x0 + 1);
  assert.equal(row.height, WHITE.y1 - PLUS.y0 + 1);

  const rects = dedup.characterCropRects(canvas);
  assert.equal(rects.length, 3);
  assert.deepEqual(rects[0], { x: 18, y: 888, width: 970, height: 338 });
  const union = { x: row.x, y: row.y, width: row.width, height: row.height };
  const tops = new Set();
  for (const rect of rects) {
    assert.ok(contains(rect, union), JSON.stringify(rect));
    assert.ok(rect.y + rect.height >= WHITE.y1);
    assert.ok(rect.x + rect.width >= PLUS.x1);
    tops.add(rect.y);
  }
  assert.ok(tops.size === 3, "the three crops should jitter");
});

test("detection falls back to the scaled CSS variants", () => {
  const blank = fakeCanvas(CANVAS_W, CANVAS_H);
  assert.equal(dedup.findCharacterRow(blank), null);
  const shortBand = fakeCanvas(CANVAS_W, CANVAS_H, ({ fill }) => {
    fill({ x0: 282, x1: 486, y0: 1000, y1: 1040 }, 250, 250, 250);
  });
  assert.equal(dedup.findCharacterRow(shortBand), null);

  const rects = dedup.characterCropRects(blank);
  assert.deepEqual(
    rects,
    dedup.CHARACTER_VARIANTS.map((rect) => ({
      x: rect.x * 2,
      y: rect.y * 2,
      width: rect.width * 2,
      height: rect.height * 2,
    }))
  );
  // The CSS fallback still ends above the measured feet. Detection is what saves them.
  assert.ok(rects[0].y + rects[0].height < WHITE.y1);
});

test("cover attachment CSS is unchanged", () => {
  const src = fs.readFileSync(path.join(__dirname, "jimeng-dedup.js"), "utf8");
  assert.match(src, /const COVER_ROTATION_DEG = -4;/);
  assert.match(src, /object-fit: contain;/);
  assert.match(src, /rotate\(\$\{COVER_ROTATION_DEG\}deg\)/);
  assert.doesNotMatch(src, /object-fit:\s*cover/);
  assert.match(src, /const CHARACTER_SLOT = \{ left: 141, top: 418, width: 103, height: 102, radius: 12 \};/);
});
