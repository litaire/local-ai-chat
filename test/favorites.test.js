import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanFavorite } from "../src/main/favorites.js";
import { Store } from "../src/main/store.js";

test("お気に入りを加え、直し、消せる。同じ指示は増やさない", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await store.saveFavorite({ text: "夕焼けの海\n水彩画風" });
  await store.saveFavorite({ text: "夜の街", name: "夜" });
  await store.saveFavorite({ text: " 夜の街 " });
  let items = await store.listFavorites();
  assert.deepEqual(items.map(({ name, text }) => [name, text]), [["夜", "夜の街"], ["夕焼けの海 水彩画風", "夕焼けの海\n水彩画風"]]);
  await store.saveFavorite({ id: items[0].id, name: "", text: "朝の街" });
  await store.deleteFavorite(items[1].id);
  items = await store.listFavorites();
  assert.deepEqual(items.map(({ name, text }) => [name, text]), [["朝の街", "朝の街"]]);
  await assert.rejects(async () => store.saveFavorite({ text: " " }), /指示がありません/);
  assert.throws(() => cleanFavorite({ text: "あ".repeat(4001) }), /4,000/);
});
