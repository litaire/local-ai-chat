import test from "node:test";
import assert from "node:assert/strict";
import { BrowserTools, MAX_ACTIONS, hasCardNumber, judgeClick, judgeEnter, pageUrl, shrinkPages, siteOf, toRecord } from "../src/main/browser-tools.js";
import { CATALOG } from "../src/main/catalog.js";

const facts = (value) => ({ label: "", link: null, editable: false, select: false, file: false, secret: false, disabled: false, toggle: false, submits: false, form: null, checkout: false, ...value });

function setup({ elements = {}, url = "https://a.example.jp/", sites = [], urls = [], allow = () => true, checkText = false } = {}) {
  const log = [];
  const asked = [];
  let current = url;
  let blocked = null;
  const pane = {
    stopped: () => false, allowPost: () => {},
    current: () => ({ url: current, tabs: [{ title: "題", url: current, active: true }] }),
    load: (next) => { log.push(["load", next]); current = next; },
    settle: async () => { const was = blocked; blocked = null; return { blocked: was }; },
    back: () => true, select: (i) => i === 0,
    call: async (method, args) => {
      if (method === "read") return { url: current, title: "題", text: "本文", part: args.part ?? 1, parts: 1 };
      if (method === "inspect") return elements[args.number] ?? null;
      if (method === "mark") return null;
      log.push([method, args]);
      const { goes } = elements[args.number] ?? {};
      if (goes) blocked = goes;
      return true;
    },
  };
  const allowed = [];
  const tools = new BrowserTools({
    pane, urls: new Set(urls), sites: new Set(sites), checkText, allowSite: async (site) => { allowed.push(site); },
    confirm: async (request) => { asked.push(request); return allow(request); },
    handoff: async (reason) => { log.push(["handoff", reason]); },
  });
  return { tools, log, asked, allowed };
}

test("開けるURLと、許可を覚える単位", () => {
  assert.equal(pageUrl("www.jma.go.jp/bosai"), "https://www.jma.go.jp/bosai");
  assert.equal(pageUrl("https://a.jp/#/x"), "https://a.jp/#/x");
  for (const bad of ["", "天気", "file:///c:/x", "javascript:alert(1)", "http://localhost:80/", "http://192.168.1.1/", "http://router.local/", "http://[::1]/", "https://user:pass@a.jp/"]) assert.equal(pageUrl(bad), null, bad);
  assert.equal(siteOf("https://www.a.jp/x"), "a.jp");
  assert.notEqual(siteOf("https://evil.a.jp/"), "a.jp");
});

test("初めてのサイトは毎回確認し、許可したサイトだけを開く", async () => {
  const { tools, asked, allowed, log } = setup({ url: null });
  assert.equal((await tools.run("browser_open", { url: "https://b.example.jp/x?q=1" })).text, "本文");
  assert.deepEqual(asked.map((a) => [a.action, a.url]), [["browser-site", "https://b.example.jp/x?q=1"]]);
  assert.deepEqual(allowed, ["b.example.jp"]);
  // 許可した後も、本人も検索結果も示していないURLは、見せてから開く
  await tools.run("browser_open", { url: "https://b.example.jp/send?data=himitsu" });
  assert.equal(asked.at(-1).action, "browser-url");
  await tools.run("browser_open", { url: "https://b.example.jp/" });
  assert.equal(asked.length, 2);
  const refused = setup({ url: null, allow: () => false });
  assert.match((await refused.tools.run("browser_open", { url: "https://b.example.jp/" })).error, /許可しなかった/);
  assert.deepEqual(refused.log, []);
  assert.equal(log.length, 3);
});

test("本人が開いたページも、許可がなければ読まない。Xは操作しない", async () => {
  const { tools } = setup({ allow: () => false });
  assert.match((await tools.run("browser_read", {})).error, /許可しなかった/);
  const x = setup({ url: "https://x.com/home" });
  assert.match((await x.tools.run("browser_read", {})).error, /操作できません/);
  assert.equal(x.asked.length, 0);
});

test("リンクの先が別のサイトなら、移る前に確認する", async () => {
  const elements = { 3: facts({ label: "提携先", link: "https://c.example.jp/", goes: "https://c.example.jp/" }) };
  const yes = setup({ elements, sites: ["a.example.jp"] });
  assert.equal((await yes.tools.run("browser_click", { number: 3 })).url, "https://c.example.jp/");
  assert.deepEqual(yes.asked.map((a) => a.site), ["c.example.jp"]);
  const no = setup({ elements, sites: ["a.example.jp"], allow: () => false });
  assert.ok((await no.tools.run("browser_click", { number: 3 })).error);
  assert.ok(!no.log.some(([m]) => m === "load"));
});

test("押す前に確認するもの、しないもの、本人が押すもの", () => {
  const link = "https://a.jp/";
  const judge = (value) => judgeClick(facts(value));
  for (const value of [{ label: "利用案内", link }, { label: "購入履歴", link }, { label: "もっと見る" }, { label: "閉じる" }, { label: "2" }, { label: "メニュー", toggle: true }]) assert.equal(judge(value), "free", value.label);
  for (const value of [{ label: "検索", submits: true }, { label: "ログアウト", link }, { label: "いいね" }, { label: "投稿する" }, { label: "カートに入れる" }, { label: "" }, { label: "次へ", submits: true }]) assert.equal(judge(value), "confirm", value.label);
  for (const value of [{ label: "購入を確定する" }, { label: "今すぐ購入", link }, { label: "レジに進む" }, { label: "Place your order" }, { label: "次へ", submits: true, checkout: true }, { label: "写真", file: true }, { label: "確定", submits: true, form: { button: "注文を確定", fields: [] } }]) assert.equal(judge(value), "self", value.label);
  assert.equal(judgeEnter(facts({ form: { button: "検索", fields: [] } })), "confirm");
  assert.equal(judgeEnter(facts({ form: { button: "支払う", fields: [] } })), "self");
  assert.equal(judge({ label: "レジャー施設", link }), "free");
});

test("断られた送信はしない", async () => {
  const send = facts({ label: "送信する", submits: true, form: { button: "送信する", fields: [{ label: "名前", value: "みなと" }] } });
  const no = setup({ elements: { 1: send }, sites: ["a.example.jp"], allow: () => false });
  assert.equal((await no.tools.run("browser_click", { number: 1 })).denied, true);
  assert.deepEqual(no.log, []);
  assert.deepEqual(no.asked[0].fields, [{ label: "名前", value: "みなと" }]);
});

test("パスワードとカード番号は入力せず、本人に代わる", async () => {
  assert.ok(hasCardNumber("4242 4242 4242 4242"));
  assert.ok(!hasCardNumber("電話 03-1234-5678、2026年12月26日"));
  const elements = { 1: facts({ label: "パスワード", editable: true, secret: true }), 2: facts({ label: "メモ", editable: true }), 3: facts({ label: "購入を確定する" }) };
  const { tools, log } = setup({ elements, sites: ["a.example.jp"] });
  await tools.run("browser_type", { number: 1, text: "x" });
  await tools.run("browser_type", { number: 2, text: "4242424242424242" });
  await tools.run("browser_click", { number: 3 });
  assert.deepEqual(log.map(([m]) => m), ["handoff", "handoff", "handoff"]);
});

test("PC内のファイルを扱う会話では、入力の前に内容を見せる", async () => {
  const elements = { 2: facts({ label: "メモ", editable: true }) };
  const { tools, asked, log } = setup({ elements, sites: ["a.example.jp"], checkText: true, allow: () => false });
  assert.ok((await tools.run("browser_type", { number: 2, text: "社外秘" })).denied);
  assert.equal(asked[0].text, "社外秘");
  assert.deepEqual(log, []);
});

test("操作の回数に上限がある", async () => {
  const { tools } = setup({ sites: ["a.example.jp"] });
  for (let i = 0; i < MAX_ACTIONS; i++) assert.equal((await tools.run("browser_read", {})).text, "本文");
  assert.match((await tools.run("browser_read", {})).error, /回数/);
});

test("本人が操作を代わったら、頼まれていた操作はせず、今のページを返す", async () => {
  const { tools, log } = setup({ elements: { 1: facts({ label: "もっと見る" }) }, sites: ["a.example.jp"] });
  let release;
  tools.takeover = new Promise((resolve) => { release = resolve; });
  const call = tools.run("browser_click", { number: 1 });
  tools.takeover = null;
  release();
  assert.match((await call).note, /自分で操作しました/);
  assert.deepEqual(log, []);
});

test("記録には、ページの文章を残さない", () => {
  assert.deepEqual(toRecord({ url: "u", title: "t", text: "長い", note: "n", part: "1 / 1" }, "検索"), { url: "u", title: "t", part: "1 / 1", target: "検索" });
});

test("長くなったら、古いページの文章から省く", () => {
  const call = (text) => ({ type: "functionCall", name: "browser_read", params: {}, result: { url: "u", text } });
  const chatHistory = [{ type: "system", text: "s" }, { type: "user", text: "前" }, { type: "model", response: ["答え"] }, { type: "user", text: "依頼" }, { type: "model", response: [call("あ".repeat(500)), call("い".repeat(500))] }];
  const options = { chatHistory, tokenizer: null, chatWrapper: { generateContextState: ({ chatHistory: h }) => ({ contextText: { tokenize: () => ({ length: JSON.stringify(h).length }) } }) } };
  const { chatHistory: shrunk } = shrinkPages({ ...options, maxTokensCount: 1300 });
  assert.equal(shrunk.length, 5);
  assert.match(shrunk[4].response[0].result.text, /省略/);
  assert.equal(shrunk[4].response[1].result.text.length, 500);
  assert.equal(chatHistory[4].response[0].result.text.length, 500);
  assert.deepEqual(shrinkPages({ ...options, maxTokensCount: 1050 }).chatHistory.map((i) => i.type), ["system", "user", "model"]);
});

test("ブラウザ操作の印は、一覧のモデルに付いている", () => {
  assert.ok(CATALOG.some((m) => m.browser));
});

test("ホスト名の最後の点や、全角の文字、間の空白で、判定をすり抜けない", () => {
  assert.equal(siteOf("https://www.x.com./a"), "x.com");
  assert.equal(pageUrl("https://x.com./a"), "https://x.com/a");
  for (const url of ["http://localhost./", "http://printer.local./", "http://router.home.arpa/"]) assert.equal(pageUrl(url), null, url);
  assert.equal(judgeClick({ label: "購　入" }), "self");
  assert.equal(judgeClick({ label: "ＢＵＹ" }), "self");
  assert.equal(judgeClick({ label: "メニューを削除" }), "confirm");
  assert.equal(judgeClick({ label: "申し込む", link: "https://a.jp/" }), "confirm");
  assert.equal(judgeClick({ label: "メニュー" }), "free");
  assert.ok(hasCardNumber("４２４２ ４２４２ ４２４２ ４２４２"));
});
