import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FileTools, rejectOverlap, rejectRoot } from "../src/main/files.js";

async function setup(t, allow = true) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "files-")));
  t.after(() => fs.rm(base, { recursive: true }));
  const root = path.join(base, "作業");
  await fs.mkdir(path.join(root, "メモ"), { recursive: true });
  await fs.writeFile(path.join(base, "secret.txt"), "秘密");
  await fs.mkdir(path.join(base, "作業2"));
  await fs.writeFile(path.join(root, "メモ", "a.txt"), "一行目\r\n二行目\r\n三行目\r\n");
  const asked = [];
  const trashed = [];
  const state = { allow, onAsk: null };
  const tools = new FileTools({
    roots: [root], readLimit: 100,
    confirm: async (r) => { asked.push(r); await state.onAsk?.(); return state.allow; },
    trash: async (p) => { trashed.push(p); await fs.rm(p, { recursive: true }); },
  });
  return { base, root, tools, asked, trashed, state };
}
const read = (...p) => fs.readFile(path.join(...p), "utf8");

test("一覧・検索・読み取りは確認なしで動く", async (t) => {
  const { tools, asked } = await setup(t);
  assert.deepEqual((await tools.run("list_files", { path: "" })).items, ["メモ/"]);
  assert.deepEqual((await tools.run("list_files", { path: "作業/" })).items, ["メモ/"]);
  assert.deepEqual((await tools.run("search_files", { query: "二行" })).hits, [{ path: "メモ/a.txt", line: 2, text: "二行目" }]);
  assert.match((await tools.run("read_file", { path: "メモ\\a.txt", start_line: 2 })).content, /^二行目\n三行目/);
  assert.deepEqual((await tools.run("read_file", { path: "a.txt", start_line: 1 })).similar, ["メモ/a.txt"]);
  assert.deepEqual((await tools.run("move_file", { from: "a.txt", to: "b.txt" })).similar, ["メモ/a.txt"]);
  assert.deepEqual(await tools.overview(), ["メモ/", "メモ/a.txt"]);
  assert.equal(asked.length, 0);
});

test("フォルダの外にはアクセスできない", async (t) => {
  const { tools, base, root, asked } = await setup(t);
  await fs.symlink(base, path.join(root, "link"));
  await fs.symlink(path.join(base, "無い"), path.join(root, "broken"));
  // Wineではリンクが実際には作られないため、作れた環境でだけ確かめる
  const linked = await fs.lstat(path.join(root, "link")).then((s) => s.isSymbolicLink(), () => false);
  if (!linked) t.diagnostic("リンクを作れない環境のため、リンクの確認を省略");
  for (const p of ["../secret.txt", "..\\secret.txt", "メモ/../../secret.txt", path.join(base, "secret.txt"), "C:\\Windows\\win.ini", "C:x", "\\\\server\\share", ...(linked ? ["link/secret.txt"] : []), "../作業2/x", "a.txt:stream", "a\0b", ""]) {
    for (const [name, params] of [["read_file", { path: p }], ["create_file", { path: p, content: "x" }], ["delete_file", { path: p }], ["move_file", { from: "メモ/a.txt", to: p }], ["move_file", { from: p, to: "b.txt" }], ["edit_file", { path: p, old_text: "秘", new_text: "x" }], ["create_folder", { path: p }]]) {
      assert.ok((await tools.run(name, params)).error, `${name} ${p}`);
    }
  }
  if (linked) {
    assert.ok((await tools.run("list_files", { path: "link" })).error);
    assert.ok((await tools.run("create_file", { path: "broken", content: "x" })).error);
    assert.ok((await tools.run("create_file", { path: "link/new.txt", content: "x" })).error);
  }
  assert.deepEqual((await tools.run("search_files", { query: "秘密" })).hits, []);
  assert.equal(await read(base, "secret.txt"), "秘密");
  assert.equal(asked.length, 0);
  assert.ok((await tools.run("constructor", {})).error);
});

test("許可しなければ何も変わらない", async (t) => {
  const { tools, root, asked } = await setup(t, false);
  const calls = [["create_file", { path: "b.txt", content: "x" }], ["create_folder", { path: "c" }], ["edit_file", { path: "メモ/a.txt", old_text: "二行目", new_text: "x" }], ["move_file", { from: "メモ/a.txt", to: "b.txt" }], ["delete_file", { path: "メモ" }]];
  for (const [name, params] of calls) assert.match((await tools.run(name, params)).error, /許可しなかった/);
  assert.equal(asked.length, calls.length);
  assert.deepEqual(await fs.readdir(root), ["メモ"]);
  assert.equal(await read(root, "メモ", "a.txt"), "一行目\r\n二行目\r\n三行目\r\n");
});

test("作成・編集・移動・削除", async (t) => {
  const { tools, root, asked, trashed } = await setup(t);
  assert.ok((await tools.run("create_file", { path: "新/b.txt", content: "$&内容" })).result);
  assert.equal(await read(root, "新", "b.txt"), "$&内容");
  assert.match((await tools.run("create_file", { path: "新/b.txt", content: "上書き" })).error, /すでに/);
  assert.ok((await tools.run("edit_file", { path: "メモ/a.txt", old_text: "一行目\n二行目", new_text: "$1\n変更" })).result);
  assert.equal(await read(root, "メモ", "a.txt"), "$1\r\n変更\r\n三行目\r\n");
  assert.match((await tools.run("edit_file", { path: "メモ/a.txt", old_text: "行目", new_text: "x" })).result, /書き換え/);
  assert.match((await tools.run("move_file", { from: "メモ/a.txt", to: "新/b.txt" })).error, /すでに/);
  assert.match((await tools.run("move_file", { from: "メモ", to: "メモ/中" })).error, /自分自身/);
  assert.ok((await tools.run("move_file", { from: "メモ/a.txt", to: "x/c.txt" })).result);
  assert.ok((await tools.run("delete_file", { path: "新" })).result);
  assert.equal(asked.at(-1).count, 1);
  assert.deepEqual(trashed, [path.join(root, "新")]);
});

test("文字コードを壊さず、確認中の変更も上書きしない", async (t) => {
  const { tools, root, state } = await setup(t);
  await fs.writeFile(path.join(root, "sjis.txt"), Buffer.from([0x93, 0xfa, 0x96, 0x7b]));
  assert.equal((await tools.run("read_file", { path: "sjis.txt" })).content, "日本");
  assert.match((await tools.run("edit_file", { path: "sjis.txt", old_text: "日本", new_text: "x" })).error, /UTF-8以外/);
  await fs.writeFile(path.join(root, "bom.txt"), "\ufeffabc");
  assert.ok((await tools.run("edit_file", { path: "bom.txt", old_text: "abc", new_text: "def" })).result);
  assert.equal(await read(root, "bom.txt"), "\ufeffdef");
  state.onAsk = () => fs.writeFile(path.join(root, "bom.txt"), "別の変更");
  assert.match((await tools.run("edit_file", { path: "bom.txt", old_text: "def", new_text: "x" })).error, /確認中/);
  assert.equal(await read(root, "bom.txt"), "別の変更");
});

test("広すぎる場所は作業フォルダにできない", () => {
  assert.ok(rejectRoot("/"));
  assert.ok(rejectRoot("/home/u", ["/home/u/app-data"]));
  assert.ok(rejectRoot("/win/system32", ["/win", undefined]));
  assert.equal(rejectRoot("/home/u/docs", ["/home/u/app-data", "/win"]), null);
});

test("先頭に付いた作業フォルダ名を取り除き、確認画面にも実際の対象を出す", async (t) => {
  const { tools, root, asked } = await setup(t);
  const name = path.basename(root);
  await fs.writeFile(path.join(root, "p.txt"), "p");
  assert.equal((await tools.run("read_file", { path: `${name}/p.txt` })).content, "p");
  assert.ok((await tools.run("move_file", { from: `./${name}/p.txt`, to: `${name}\\q.txt` })).result);
  assert.deepEqual([asked.at(-1).path, asked.at(-1).to], ["p.txt", "q.txt"]);
  assert.equal(await read(root, "q.txt"), "p");
  assert.ok((await tools.run("read_file", { path: `${name}/../../x` })).error);
  assert.ok((await tools.run("delete_file", { path: `${name}/` })).error); // 作業フォルダ自体は消せない
  // 同じ名前のフォルダが本当にあるときは、そのまま扱う
  await fs.mkdir(path.join(root, name));
  await fs.writeFile(path.join(root, name, "q.txt"), "内側");
  assert.equal((await tools.run("read_file", { path: `${name}/q.txt` })).content, "内側");
});

/** 「作業」のほかに、もう1つの作業フォルダを使う。 */
async function setupTwo(t, otherName = "資料") {
  const { base, root } = await setup(t);
  const other = path.join(base, "別", otherName);
  await fs.mkdir(other, { recursive: true });
  await fs.writeFile(path.join(other, "b.txt"), "二行目の写し");
  const asked = [];
  const trashed = [];
  const tools = new FileTools({ roots: [root, other], confirm: async (r) => { asked.push(r); return true; }, trash: async (p) => { trashed.push(p); await fs.rm(p, { recursive: true }); } });
  return { base, root, other, tools, asked, trashed };
}

test("複数の作業フォルダを、名前を付けて同時に使う", async (t) => {
  const { root, other, tools, asked } = await setupTwo(t);
  assert.deepEqual((await tools.run("list_files", { path: "" })).items, ["作業/", "資料/"]);
  assert.deepEqual((await tools.run("list_files", { path: "作業" })).items, ["メモ/"]);
  assert.deepEqual((await tools.run("search_files", { query: "二行目" })).hits.map((h) => h.path), ["作業/メモ/a.txt", "資料/b.txt"]);
  assert.deepEqual(await tools.overview(), ["作業/", "作業/メモ/", "作業/メモ/a.txt", "資料/", "資料/b.txt"]);
  assert.equal((await tools.run("read_file", { path: "資料\\b.txt" })).content, "二行目の写し");
  // フォルダをまたぐ移動では、確認画面に両方の場所を出す
  assert.ok((await tools.run("move_file", { from: "資料/b.txt", to: "作業/メモ/b.txt" })).result);
  assert.deepEqual(asked.at(-1), { action: "move", path: "資料/b.txt", to: "作業/メモ/b.txt", folder: `${other}\n${root}` });
  assert.equal(await read(root, "メモ", "b.txt"), "二行目の写し");
  assert.deepEqual(await fs.readdir(other), []);
});

test("複数の作業フォルダでも、外側と、フォルダ自体には触れない", async (t) => {
  const { tools, asked } = await setupTwo(t);
  for (const p of ["メモ/a.txt", "secret.txt", "作業/../secret.txt", "資料/../../作業/メモ/a.txt", "../資料/b.txt", "/etc/passwd"]) {
    assert.ok((await tools.run("read_file", { path: p })).error, p);
    assert.ok((await tools.run("delete_file", { path: p })).error, p);
  }
  assert.ok((await tools.run("delete_file", { path: "資料" })).error);
  assert.deepEqual((await tools.run("read_file", { path: "作業/b.txt" })).similar, ["資料/b.txt"]);
  assert.match((await tools.run("read_file", { path: "b.txt" })).error, /作業、資料/);
  assert.equal(asked.length, 0);
});

test("同じ名前のフォルダは番号で区別し、重なるフォルダは登録させない", async (t) => {
  const { tools } = await setupTwo(t, "作業");
  assert.equal((await tools.run("read_file", { path: "作業 (2)/b.txt" })).content, "二行目の写し");
  assert.equal(rejectOverlap("/a/b", ["/a/c", "/a/bc"]), null);
  for (const root of ["/a/b", "/a/b/c", "/a"]) assert.ok(rejectOverlap(root, ["/a/b"]), root);
  assert.ok(rejectOverlap("/x", Array.from({ length: 10 }, (_, i) => `/y${i}`)));
});

test("確認画面で別の名前に見えるものと、Windowsで扱えない名前を断る", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lc-"));
  t.after(() => fs.rm(root, { recursive: true }));
  const tools = new FileTools({ roots: [root], confirm: async () => true });
  for (const name of ["a\u202egpj.exe", "a\nb.txt", "a\u200b.txt", "CON", "sub/nul.txt", "x.", "a /b.txt"]) assert.ok((await tools.run("create_file", { path: name, content: "x" })).error, JSON.stringify(name));
  assert.deepEqual(await fs.readdir(root), []);
  assert.equal((await tools.run("create_file", { path: "./コンソール.v1.txt", content: "x" })).result, "作成しました");
});
