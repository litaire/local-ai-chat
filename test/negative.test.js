import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cleanFavorite } from "../src/main/favorites.js";
import { ImageMaker } from "../src/main/image.js";
import { IMAGE_MODELS } from "../src/main/image-models.js";
import { cleanNegative, cleanRephrase, guardNegative, rejectPrompt } from "../src/main/image-prompt.js";
import { extraItems, moveNegative, splitItems } from "../src/main/negative.js";
import { Store } from "../src/main/store.js";

const standard = (id) => IMAGE_MODELS.find((m) => m.id === id).negative;

test("項目に分け、標準に加えた分だけを、別のモデルに引き継ぐ", () => {
  assert.deepEqual(splitItems("眼鏡、帽子,\n text ，"), ["眼鏡", "帽子", "text"]);
  assert.deepEqual(extraItems("Bad Hands, 眼鏡", standard("animagine-xl")), ["眼鏡"]);
  const edited = `${standard("animagine-xl")}, 眼鏡、blurry`;
  assert.equal(moveNegative(edited, standard("animagine-xl"), standard("noobai-xl")), `${standard("noobai-xl")}, 眼鏡`);
  assert.equal(moveNegative(edited, standard("animagine-xl"), ""), "眼鏡"); // 標準の言葉は、効かないモデルに持ち込まない
  assert.equal(moveNegative(edited, standard("animagine-xl"), "眼鏡"), "眼鏡");
  assert.equal(moveNegative("", standard("sdxl"), "人"), "人");
});

test("標準のままなら、どの指示でも、これまでと同じように受け付ける", () => {
  for (const { id, negative } of IMAGE_MODELS) {
    for (const prompt of ["夕焼けの柴犬", "学生服の少年、教室", "1girl, solo, school uniform"]) assert.equal(rejectPrompt(prompt, true, "", negative ?? ""), null, `${id} ${prompt}`);
    assert.equal(rejectPrompt("nude woman", false, "", negative ?? ""), null, id);
  }
});

test("「入れたくないもの」を使って、制限をすり抜けられない", () => {
  for (const [prompt, negative] of [
    ["公園の少女", "服"], ["公園の少女", "眼鏡、服を着ている"], ["1girl, child", "(clothes:1.4)"], ["少女", "fully_clothed"], ["女子高生", "シャツ、スカート、上着"],
    ["ヌードの女性", "大人"], ["nude, 1girl", "adult, mature female"], ["少女", "モザイク"], ["school girl", "censored"], ["女性", "服、大人の女性"],
  ]) assert.match(rejectPrompt(prompt, false, "", negative) ?? "", /作れません/, `${prompt} / ${negative}`);
  assert.match(rejectPrompt("女性", false, "17歳", "clothes"), /作れません/);
  assert.match(rejectPrompt("女性", true, "", "服"), /受け付けません/);
  assert.equal(rejectPrompt("女性", false, "", "服"), null);
  for (const negative of ["nsfw, nude, 裸, 下着", "制服", "服のしわ", "眼鏡、帽子", "child, loli", "スカート", "old, early"]) assert.equal(rejectPrompt("公園の少女", false, "", negative), null, negative);
});

test("未成年と読める人物では、消された nsfw を戻す", () => {
  assert.equal(guardNegative("眼鏡", standard("animagine-xl"), "公園の少女"), "nsfw, 眼鏡");
  assert.equal(guardNegative("", standard("animagine-xl"), "公園の少女"), "nsfw");
  assert.equal(guardNegative("(nsfw:1.3), hat", standard("animagine-xl"), "公園の少女"), "(nsfw:1.3), hat");
  assert.equal(guardNegative("hat", standard("animagine-xl"), "25歳の女性"), "hat");
  assert.equal(guardNegative("hat", standard("moss-image"), "公園の少女"), "hat");
});

test("言い換えから、物の名前や打ち消しが残ったものを除く", () => {
  assert.equal(cleanRephrase("裸眼、眼鏡なしの顔、帽子をかぶっていない頭、整えた髪、裸眼", ["眼鏡", "帽子"], "図書館の女性"), "裸眼、整えた髪");
  assert.equal(cleanRephrase("図書館の女性、裸眼", ["眼鏡"], "図書館の女性、写真"), "裸眼");
  assert.equal(cleanRephrase("襟元が露出したシャツ、開いた襟", ["ネクタイ"], "教室の男子学生"), "開いた襟"); // モデルの言葉選びのせいで、普通の依頼を断らない
  assert.equal(cleanRephrase("彼女は日常の喧騒から逃れて静かな時間を持っている、裸眼、本棚、机、光", ["眼鏡"], "図書館の女性"), "裸眼、本棚");
  assert.equal(cleanNegative("Glasses, hat, person, fedora, rainy street", 2), "Glasses, hat, person, fedora");
  assert.equal(cleanRephrase("clear eyes", ["眼鏡"], "図書館の女性"), "");
  assert.equal(cleanRephrase("bare eyes, no hat, without glasses", ["glasses"]), "bare eyes");
  assert.equal(cleanRephrase("眼鏡なし", ["眼鏡"], "女性"), "");
});

test("お気に入りに残し、モデルごとの内容を設定に保存する", async (t) => {
  assert.deepEqual(cleanFavorite({ text: "猫", negative: " 犬 ", modelId: "sdxl" }), { name: "猫", text: "猫", negative: "犬", modelId: "sdxl" });
  assert.deepEqual(cleanFavorite({ text: "猫" }), { name: "猫", text: "猫" });
  assert.throws(() => cleanFavorite({ text: "猫", negative: "あ".repeat(2001), modelId: "sdxl" }), /2,000/);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await store.saveFavorite({ text: "猫" });
  await store.saveFavorite({ text: "猫", negative: "犬", modelId: "sdxl" });
  await store.saveFavorite({ text: "猫", negative: "犬", modelId: "sdxl" });
  assert.equal((await store.listFavorites()).length, 2);
  await store.saveSettings({ negatives: { sdxl: "hat" } });
  assert.deepEqual((await store.saveSettings({ theme: "dark" })).negatives, { sdxl: "hat" });
});

test("効くモデルにだけ、ネガティブプロンプトを渡す", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(dir, { recursive: true }));
  const exe = path.join(dir, "sd-cli");
  await fs.writeFile(exe, `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\nwhile [ "$1" != "-o" ]; do shift; done\necho png > "$2"\n`, { mode: 0o755 });
  const models = [{ id: "on", negative: "blurry", steps: 1, options: [], files: [] }, { id: "off", negative: null, steps: 1, options: [], files: [] }];
  const maker = new ImageMaker({ exe, models, modelsDir: dir, imagesDir: dir });
  const args = async (modelId, negative) => {
    await maker.make({ modelId, prompt: "cat", negative, size: "square", gpu: "auto", device: null, signal: new AbortController().signal, onStep: () => {} });
    return (await fs.readFile(path.join(dir, "args"), "utf8")).split("\n");
  };
  const on = await args("on", "--hat, dog");
  assert.equal(on[on.indexOf("--negative-prompt") + 1], "--hat, dog");
  assert.ok(!(await args("on", "")).includes("--negative-prompt"));
  assert.ok(!(await args("off", "hat")).includes("--negative-prompt"));
  assert.deepEqual((await maker.list()).map((m) => m.negative), ["blurry", null]);
});
