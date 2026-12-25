import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanQuery } from "../src/main/gemma4.js";
import { projectFilesPrompt, projectInstructions, runProjectTool } from "../src/main/project.js";
import { Store } from "../src/main/store.js";
import { hasLocalData } from "../src/main/web.js";

test("プロジェクトを保存し、参考ファイルを追加・置き換え・削除する", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "project-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const store = new Store(root);
  await store.init();
  await store.createProject({ id: "p-1", name: "仕事" });
  await store.saveChat({ id: "c-1", title: "中", updatedAt: 1, projectId: "p-1", messages: [] });
  await Promise.all([
    store.updateProject({ id: "p-1", instructions: "短く" }),
    store.addProjectFiles("p-1", [{ name: "a.txt", text: "古い" }, { name: "b.txt", text: "B" }]),
    store.addProjectFiles("p-1", [{ name: "a.txt", text: "新しい" }]),
    store.removeProjectFile("p-1", "b.txt"),
  ]);
  const project = await store.getProject("p-1");
  assert.deepEqual([project.name, project.instructions, project.files], ["仕事", "短く", [{ name: "a.txt", text: "新しい" }]]);
  assert.deepEqual((await store.listProjects())[0].files, [{ name: "a.txt", length: 3 }]);
  await assert.rejects(store.addProjectFiles("p-1", Array.from({ length: 50 }, (_, i) => ({ name: `${i}`, text: "" }))), /50件/);
  assert.equal((await store.getProject("p-1")).files.length, 1);
  assert.throws(() => store.deleteProject("../settings"));
  await store.deleteProject("p-1");
  assert.deepEqual(await store.listProjects(), []);
  assert.equal((await store.listChats()).length, 1); // 会話は残る
  await assert.rejects(store.updateProject({ id: "p-1", name: "x" }), /読み込めません/);
});

test("長い参考ファイルを検索し、分けて読む", () => {
  const files = [{ name: "規程.txt", text: `${"あ".repeat(250)}\n出張 の日当は2,300円\n出張の申請` }, { name: "b.txt", text: "無関係" }];
  const { results } = runProjectTool(files, "project_search", { query: "出張 日当" }, 100);
  assert.equal(results.length, 2);
  assert.match(results[0].text, /2,300円/);
  assert.equal(results[0].part, 3);
  assert.match(runProjectTool(files, "project_read", { name: "規程.txt", part: results[0].part }, 100).content, /2,300円/);
  assert.equal(runProjectTool(files, "project_read", { name: "規程.txt", part: 99 }, 100).part, "3 / 3");
  assert.match(runProjectTool(files, "project_read", { name: "../x" }, 100).error, /規程\.txt/);
  assert.deepEqual(runProjectTool(files, "project_search", { query: "存在しない語" }, 100).results, []);
  assert.ok(runProjectTool(files, "project_search", {}, 100).error);
});

test("AIに渡す文章を作る", () => {
  const files = [{ name: "a.txt", text: "本文です" }];
  assert.match(projectFilesPrompt(files, { full: true }), /a\.txt\n本文です/);
  assert.doesNotMatch(projectFilesPrompt(files, { full: false }), /本文です/);
  assert.equal(projectInstructions({ name: "x", instructions: " " }), "");
});

test("参考ファイルを使った会話は、外した後もWeb検索の前に確認する", () => {
  const plain = [{ role: "user", content: "a" }, { role: "assistant", content: "b" }];
  assert.equal(hasLocalData(plain, 0), false);
  assert.equal(hasLocalData(plain, 1), true);
  assert.equal(hasLocalData([plain[0], { ...plain[1], usedFiles: true }], 0), true);
});

test("検索語に混ざった制御用の文字列を取り除く", () => {
  assert.equal(cleanQuery({ query: "出張 日当}}<tool_call|><|channel>thought" }).query, "出張 日当");
  assert.equal(cleanQuery({ query: "a <b> {c}" }).query, "a <b> {c}");
  assert.deepEqual(cleanQuery({ path: "x" }), { path: "x" });
});
