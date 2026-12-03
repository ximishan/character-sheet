"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const CANVAS = { width: 498, height: 620 };
// Same box the compositor uses for the character thumbnail.
const CHARACTER_SLOT = { x: 141, y: 418, width: 103, height: 102 };
// Plus plate measured from desktop/assets/jimeng-chrome.png.
const PLUS_BUTTON = { x: 254, y: 418, width: 102, height: 101 };
// Lowest point of the -4deg cover, from the cover card's rotated corner.
const COVER_LOWEST_Y = 340;

function loadVariants() {
  const src = fs.readFileSync(path.join(__dirname, "jimeng-dedup.js"), "utf8");
  const match = src.match(/const CHARACTER_VARIANTS = (\[[\s\S]*?\]);/);
  assert.ok(match, "CHARACTER_VARIANTS not found");
  return Function(`"use strict"; return (${match[1]});`)();
}

function contains(outer, inner) {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

test("人物 crops sit on the character row and keep a small top margin", () => {
  const variants = loadVariants();
  assert.equal(variants.length, 3);
  const tops = new Set();
  const sizes = new Set();
  for (const rect of variants) {
    assert.ok(rect.x >= 0 && rect.y >= 0);
    assert.ok(rect.x + rect.width <= CANVAS.width);
    assert.ok(rect.y + rect.height <= CANVAS.height);
    assert.ok(contains(rect, CHARACTER_SLOT), `misses character slot ${JSON.stringify(rect)}`);
    assert.ok(contains(rect, PLUS_BUTTON), `misses plus button ${JSON.stringify(rect)}`);
    assert.ok(rect.y >= COVER_LOWEST_Y + 24, `still reaches the cover ${JSON.stringify(rect)}`);
    const topMargin = CHARACTER_SLOT.y - rect.y;
    const bottomMargin = rect.y + rect.height - (CHARACTER_SLOT.y + CHARACTER_SLOT.height);
    assert.ok(topMargin >= 16 && topMargin <= 40, `top margin ${topMargin}`);
    assert.ok(bottomMargin >= 16 && bottomMargin <= 48, `bottom margin ${bottomMargin}`);
    tops.add(rect.y);
    sizes.add(`${rect.width}x${rect.height}`);
  }
  assert.ok(tops.size >= 2, "crop offsets should still jitter");
  assert.ok(sizes.size >= 2, "crop sizes should still jitter");
});

test("cover attachment CSS is unchanged", () => {
  const src = fs.readFileSync(path.join(__dirname, "jimeng-dedup.js"), "utf8");
  assert.match(src, /const COVER_ROTATION_DEG = -4;/);
  assert.match(src, /object-fit: contain;/);
  assert.match(src, /rotate\(\$\{COVER_ROTATION_DEG\}deg\)/);
  assert.doesNotMatch(src, /object-fit:\s*cover/);
});
