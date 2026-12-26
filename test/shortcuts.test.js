import test from "node:test";
import assert from "node:assert/strict";
import { SHORTCUTS, shortcutFor } from "../src/renderer/shortcuts.js";

test("押されたキーに合う操作を返し、変換中やほかの組み合わせでは何もしない", () => {
  assert.equal(shortcutFor({ key: "n", ctrlKey: true }), "new");
  assert.equal(shortcutFor({ key: "N", ctrlKey: true }), "new"); // Caps Lock
  assert.equal(shortcutFor({ key: "Escape" }), "stop");
  assert.equal(shortcutFor({ key: "End", ctrlKey: true }), "bottom");
  assert.equal(shortcutFor({ key: "f", ctrlKey: true }), "find");
  assert.equal(shortcutFor({ key: "F", ctrlKey: true, shiftKey: true }), "search");
  for (const event of [{ key: "n" }, { key: "Escape", isComposing: true }, { key: "Escape", keyCode: 229 }, { key: "n", ctrlKey: true, shiftKey: true }, { key: "n", ctrlKey: true, repeat: true }, { key: "Escape", ctrlKey: true }]) assert.equal(shortcutFor(event), null);
  assert.equal(new Set(SHORTCUTS.map(({ keys }) => keys)).size, SHORTCUTS.length);
});
