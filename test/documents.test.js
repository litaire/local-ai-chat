import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { DocumentReader } from "../src/main/document-reader.js";
import { describeFormat, extractDocument, formatNumber, isDocument } from "../src/main/documents.js";
import { FileTools } from "../src/main/files.js";
import { attachedFiles, toPrompt } from "../src/main/history.js";

const zip = (files) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)]))));
const word = (body, styles = "") => zip({ "word/document.xml": `<w:document xmlns:w="w" xmlns:mc="mc"><w:body>${body}</w:body></w:document>`, ...(styles && { "word/styles.xml": `<w:styles xmlns:w="w">${styles}</w:styles>` }) });
const p = (text, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (name) => fs.readFile(new URL(`fixtures/${name}`, import.meta.url));

test("Word: 見出し、箇条書き、表、改行を読む", async () => {
  const text = await extractDocument("a.docx", word(
    `${p("規程", '<w:pStyle w:val="1"/>')}${p("項目", "<w:numPr/>")}<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>一行目</w:t><w:br/><w:t>二行目</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc>${p("区分")}</w:tc><w:tc>${p("日当")}</w:tc></w:tr><w:tr><w:tc>${p("東京")}</w:tc><w:tc>${p("2,350円")}${p("税込")}</w:tc></w:tr></w:tbl>`,
    '<w:style w:styleId="1"><w:name w:val="heading 1"/></w:style>',
  ));
  assert.equal(text, "# 規程\n- 項目\n一行目\n二行目\n| 区分 | 日当 |\n| 東京 | 2,350円 税込 |");
});

test("Word: 消された文章、ふりがな、二重に入った図形の文章は除く", async () => {
  const text = await extractDocument("a.docx", word(`<w:p><w:del><w:r><w:delText>旧</w:delText><w:t>旧</w:t></w:r></w:del><w:ins><w:r><w:t>新</w:t></w:r></w:ins>
    <w:r><w:ruby><w:rt><w:r><w:t>かんじ</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby></w:r>
    <mc:AlternateContent><mc:Choice><w:txbxContent>${p("図の中")}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p("図の中")}</w:txbxContent></mc:Fallback></mc:AlternateContent><w:r><w:t>の後</w:t></w:r></w:p>`));
  assert.equal(text, "図の中\n新漢字の後");
});

test("Excel: シートごとに、日付や割合を見た目に近い形で読む", async () => {
  const text = await extractDocument("a.xlsx", zip({
    "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet name="売上" r:id="rId1"/><sheet name="控え" state="hidden" r:id="rId2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>品名</t></si><si><r><t>東</t></r><r><t>京</t></r><rPh><t>トウキョウ</t></rPh></si></sst>",
    "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="176" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot;"/></numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="176"/><xf numFmtId="10"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
      <row r="3"><c r="A3" s="1"><v>46381</v></c><c r="B3" s="2"><v>0.125</v></c><c r="C3"><f>A1*3</f><v>0.30000000000000004</v></c><c r="D3"><f>SUM(A1:A2)</f></c><c r="E3" t="b"><v>1</v></c><c r="F3" t="inlineStr"><is><t>直接</t></is></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row><c><v>5</v></c></row></sheetData></worksheet>',
  }));
  assert.equal(text, "【シート: 売上】\n1行: 品名 |  | 東京\n3行: 2026/12/25 | 12.50% | 0.3 | =SUM(A1:A2) | TRUE | 直接\n\n【シート: 控え（非表示）】\n1行: 5");
});

test("Excelの書式を見分ける", () => {
  assert.deepEqual(describeFormat("[$-411]ggge\"年\"m\"月\"d\"日\";@"), { date: true });
  assert.deepEqual(describeFormat("[h]:mm:ss"), { time: true, elapsed: true });
  assert.deepEqual(describeFormat("#,##0_ ;[Red]\\-#,##0"), {});
  assert.deepEqual(describeFormat("0.00E+00"), {});
  assert.deepEqual(describeFormat("G/標準"), {});
  assert.equal(formatNumber("1.5", { time: true, elapsed: true }), "36:00:00");
  assert.equal(formatNumber("46381.625", { date: true, time: true }), "2026/12/25 15:00");
  assert.equal(formatNumber("1", { date: true }), "1900/1/1");
});

test("PDF: 文字を埋め込んでいない日本語PDFも、ページごとに読む", async () => {
  const text = await extractDocument("請求書.PDF", await fixture("請求書.pdf"));
  assert.match(text, /^【1ページ】\n請求書\n合計金額は48,600円です。/);
  assert.match(text, /【2ページ】\n2ページ目\n振込先は青空銀行$/);
});

test("読めないファイルは、理由を伝える", async () => {
  await assert.rejects(extractDocument("a.pdf", await fixture("scan.pdf")), /スキャン/);
  await assert.rejects(extractDocument("a.pdf", Buffer.from("not a pdf")), /壊れ/);
  await assert.rejects(extractDocument("a.docx", Buffer.from("not a zip")), /壊れ/);
  await assert.rejects(extractDocument("a.xlsx", word(p("Word"))), /拡張子と違う/);
  await assert.rejects(extractDocument("a.doc", Buffer.from("x")), /docx形式で保存/);
  await assert.rejects(extractDocument("a.xlsx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0])), /パスワード/);
  assert.ok(isDocument("A.XLSX") && !isDocument("a.txt") && !isDocument("constructor"));
});

test("展開すると巨大になるファイルは、途中でやめる", async () => {
  const bomb = Buffer.from(zipSync({ "word/document.xml": new Uint8Array(210 * 1024 * 1024) }));
  assert.ok(bomb.length < 2 ** 20);
  await assert.rejects(extractDocument("a.docx", bomb), /大きすぎる/);
});

test("作業フォルダの文書を読み、検索できる。書き換えと作成はできない", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "文書-"));
  await fs.writeFile(path.join(root, "請求書.pdf"), await fixture("請求書.pdf"));
  await fs.writeFile(path.join(root, "壊れ.docx"), "x");
  const tools = new FileTools({ roots: [root], readDocument: extractDocument, confirm: () => { throw new Error("確認は出ないはず"); } });
  assert.match((await tools.run("read_file", { path: "請求書.pdf" })).content, /48,600円/);
  assert.deepEqual((await tools.run("search_files", { query: "青空銀行" })).hits, [{ path: "請求書.pdf", line: 8, text: "振込先は青空銀行" }]);
  assert.match((await tools.run("read_file", { path: "壊れ.docx" })).error, /壊れ/);
  assert.match((await tools.run("edit_file", { path: "請求書.pdf", old_text: "請求書", new_text: "x" })).error, /読むだけ/);
  assert.match((await tools.run("create_file", { path: "新しい.docx", content: "x" })).error, /作れません/);
});

test("長い添付は名前だけを渡し、同じ名前なら新しいほうを使う", () => {
  const messages = [
    { role: "user", content: "見て", attachments: [{ name: "a.pdf", text: "旧" }] }, { role: "assistant", content: "はい" },
    { role: "user", content: "直した", attachments: [{ name: "a.pdf", text: "新" }, { name: "b.pdf", text: "別" }] },
  ];
  assert.deepEqual(attachedFiles(messages), [{ name: "a.pdf", text: "新" }, { name: "b.pdf", text: "別" }]);
  const { history, prompt } = toPrompt(messages, "", { namesOnly: true });
  assert.ok(!history[0].text.includes("旧") && history[0].text.includes("a.pdf"));
  assert.ok(prompt.includes("b.pdf") && prompt.endsWith("直した"));
});

test("読み取りのプロセスが止まっても、次は新しいプロセスで読む", async () => {
  const started = [];
  const replies = [(child) => child.emit("exit"), () => {}, (child, { id, name }) => child.emit("message", { id, text: `${name}の中身` })];
  const reader = new DocumentReader(() => {
    const child = Object.assign(new EventEmitter(), { kill() {}, postMessage: (message) => { const reply = replies.shift(); setImmediate(() => reply(child, message)); } });
    started.push(child);
    return child;
  }, { timeout: 50 });
  await assert.rejects(reader.read("a.pdf", Buffer.from("1")), /読み取れません/);
  await assert.rejects(reader.read("a.pdf", Buffer.from("1")), /時間/);
  assert.equal(await reader.read("a.pdf", Buffer.from("1")), "a.pdfの中身");
  assert.equal(await reader.read("別名.pdf", Buffer.from("1")), "a.pdfの中身"); // 同じ内容は読み直さない
  assert.equal(started.length, 3);
  reader.dispose();
});
