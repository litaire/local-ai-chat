// PDF、Word、Excelから文字を取り出す。壊れたファイルに備え、アプリでは別プロセス（document-worker.js）で動かす。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Unzip, UnzipInflate } from "fflate";
import { SaxesParser } from "saxes";

const MAX_CHARS = 1_000_000;
const MAX_ENTRY_BYTES = 200 * 1024 * 1024;
const MAX_BLANK_COLUMNS = 200;
const CUT_NOTE = "（長いため、ここまでの内容だけを取り出しました）";

const DOCUMENTS = { ".pdf": readPdf, ".docx": readDocx, ".docm": readDocx, ".xlsx": readXlsx, ".xlsm": readXlsx };
const OLD_FORMATS = { ".doc": "docx", ".xls": "xlsx" };

const extension = (name) => path.extname(String(name)).toLowerCase();
export const isDocument = (name) => Object.hasOwn(DOCUMENTS, extension(name)) || Object.hasOwn(OLD_FORMATS, extension(name));

/** 決まった長さまで文章をためる。add は、いっぱいになると false を返す。 */
class Output {
  #lines = [];
  #length = 0;
  full = false;

  add(line) {
    if (this.full) return false;
    this.#length += line.length + 1;
    if (this.#length > MAX_CHARS) {
      this.full = true;
      line = CUT_NOTE;
    }
    this.#lines.push(line);
    return !this.full;
  }

  toString() { return this.#lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(); }
}

export async function extractDocument(name, buffer) {
  const type = extension(name);
  if (Object.hasOwn(OLD_FORMATS, type)) throw new Error(`古い形式（${type}）は読めません。${type === ".doc" ? "Word" : "Excel"}で開き、${OLD_FORMATS[type]}形式で保存し直してください`);
  // パスワード付きのWordとExcelは、zipではなく古い入れ物の形式になる
  if (type !== ".pdf" && buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw new Error("パスワードで保護されているため読めません");
  const text = await DOCUMENTS[type](buffer);
  if (!text) throw new Error(type === ".pdf" ? "文字の情報がないPDFのため読めません（スキャンした画像など）" : "文字が見つかりませんでした");
  return text;
}

/* ---------- PDF ---------- */
let pdfjs = null;

async function readPdf(buffer) {
  // 描画用の部品は使わないが、読み込むときに存在だけは必要になる
  globalThis.DOMMatrix ??= class {};
  globalThis.Path2D ??= class {};
  pdfjs ??= await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = import.meta.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const base = path.dirname(fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")));
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer), verbosity: pdfjs.VerbosityLevel.ERRORS, isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
    cMapUrl: "cmaps/", // 日本語の文字コード表。古い日本語PDFで必要になる
    BinaryDataFactory: class {
      async fetch({ kind, filename }) {
        if (kind !== "cMapUrl") throw new Error("描画用のデータは使いません");
        return new Uint8Array(readFileSync(path.join(base, "cmaps", path.basename(filename))));
      }
    },
  });
  try {
    const document = await task.promise;
    const output = new Output();
    let found = false;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      const text = items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("").replace(/[ \t]+\n/g, "\n").trim();
      page.cleanup();
      found ||= Boolean(text);
      if (!output.add(`【${number}ページ】\n${text}\n`)) break;
    }
    return found ? output.toString() : "";
  } catch (error) {
    if (error.name === "PasswordException") throw new Error("パスワードで保護されているため読めません");
    if (error.name === "InvalidPDFException") throw new Error("PDFが壊れているため読めません");
    throw error;
  } finally {
    await task.destroy();
  }
}

/* ---------- WordとExcelに共通 ---------- */
/** zipの中から、必要なファイルだけを文章として取り出す。 */
function unzipText(buffer, wanted) {
  const files = new Map();
  let total = 0;
  const unzip = new Unzip((entry) => {
    if (!wanted(entry.name)) return;
    const decoder = new TextDecoder();
    const chunks = [];
    entry.ondata = (error, data, final) => {
      if (error) throw error;
      total += data.length;
      if (total > MAX_ENTRY_BYTES) throw new Error("展開すると大きすぎるため読めません");
      chunks.push(decoder.decode(data, { stream: !final }));
      if (final) files.set(entry.name, chunks.join(""));
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const STEP = 65536; // 少しずつ渡し、展開後の大きさを途中で確かめる
  for (let at = 0; at < buffer.length; at += STEP) unzip.push(buffer.subarray(at, at + STEP), at + STEP >= buffer.length);
  if (!files.size) throw new Error("ファイルが壊れているか、中身が拡張子と違うため読めません");
  return files;
}

const local = (name) => name.slice(name.indexOf(":") + 1);

/** XMLを順に読む。要素名は接頭辞を除いて渡す。 */
function parseXml(xml, { open = () => {}, close = () => {}, text = () => {} }) {
  const parser = new SaxesParser();
  parser.on("opentag", ({ name, attributes }) => open(local(name), attributes));
  parser.on("closetag", ({ name }) => close(local(name)));
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("error", (error) => { throw error; });
  parser.write(xml).close();
}

/** 接頭辞の違いを気にせず属性を取り出す。 */
const attr = (attributes, name) => attributes[Object.keys(attributes).find((key) => local(key) === name)];

/* ---------- Word ---------- */
function readDocx(buffer) {
  const files = unzipText(buffer, (name) => /^word\/(document|styles|footnotes|endnotes)\d*\.xml$/.test(name));
  const main = [...files.keys()].find((name) => /^word\/document\d*\.xml$/.test(name));
  if (!main) throw new Error("ファイルが壊れているか、中身が拡張子と違うため読めません");
  const headings = files.has("word/styles.xml") ? headingStyles(files.get("word/styles.xml")) : new Map();
  const output = new Output();
  readWordXml(files.get(main), headings, output);
  for (const [name, title] of [["word/footnotes.xml", "脚注"], ["word/endnotes.xml", "文末脚注"]]) {
    if (!files.has(name)) continue;
    const notes = new Output();
    readWordXml(files.get(name), headings, notes);
    if (notes.toString()) output.add(`\n【${title}】\n${notes}`);
  }
  return output.toString();
}

/** スタイルの番号から見出しの段階を引く表を作る。日本語版のWordでは番号が「1」などになる。 */
function headingStyles(xml) {
  const levels = new Map();
  let id = null;
  parseXml(xml, {
    open: (name, attributes) => {
      if (name === "style") id = attr(attributes, "styleId");
      const level = name === "name" && /^(?:heading|見出し)\s*(\d)$/i.exec(attr(attributes, "val"))?.[1];
      if (level) levels.set(id, Number(level));
    },
  });
  return levels;
}

function readWordXml(xml, headings, output) {
  const SKIP = new Set(["Fallback", "del", "moveFrom", "rt", "instrText"]); // 二重に入っている互換用の内容、消された文章、ふりがななど
  const tables = []; // 入れ子の表。{ row, cell }
  const outer = []; // 図形の文章は段落の中に段落が入るため、外側の段落を取っておく
  let skip = 0;
  let paragraph = null;
  let inText = false;
  const append = (value) => { if (paragraph) paragraph.text += value; };
  parseXml(xml, {
    open: (name, attributes) => {
      if (skip || SKIP.has(name)) return void skip++;
      if (name === "p") {
        if (paragraph) outer.push(paragraph);
        paragraph = { text: "", mark: "" };
      } else if (name === "pStyle" && paragraph && headings.has(attr(attributes, "val"))) paragraph.mark = `${"#".repeat(headings.get(attr(attributes, "val")))} `;
      else if (name === "numPr" && paragraph) paragraph.mark ||= "- ";
      else if (name === "t") inText = true;
      else if (name === "tab") append("\t");
      else if (name === "br" || name === "cr") append("\n");
      else if (name === "noBreakHyphen") append("-");
      else if (name === "tbl") tables.push({ row: [], cell: [] });
      else if (name === "tr") tables.at(-1).row = [];
      else if (name === "tc") tables.at(-1).cell = [];
    },
    text: (value) => { if (inText && !skip) append(value); },
    close: (name) => {
      if (skip) return void skip--;
      if (name === "t") inText = false;
      else if (name === "tabs" && paragraph) paragraph.text = ""; // 段落の設定にあるタブ位置は、文章ではない
      else if (name === "p") {
        const { text, mark } = paragraph;
        paragraph = outer.pop() ?? null;
        const line = text.trim() ? mark + text.trim() : "";
        if (tables.length) tables.at(-1).cell.push(line);
        else output.add(line);
      } else if (name === "tc") tables.at(-1).row.push(tables.at(-1).cell.filter(Boolean).join(" ").replace(/\s*\n\s*/g, " "));
      else if (name === "tr") {
        const line = `| ${tables.at(-1).row.join(" | ")} |`;
        if (tables.length > 1) tables.at(-2).cell.push(line);
        else output.add(line);
      } else if (name === "tbl") {
        tables.pop();
        if (!tables.length) output.add("");
      }
    },
  });
}

/* ---------- Excel ---------- */
function readXlsx(buffer) {
  const files = unzipText(buffer, (name) => /^xl\/(?:workbook|sharedStrings|styles|worksheets\/[^/]+|_rels\/workbook)\.xml(?:\.rels)?$/.test(name));
  if (!files.has("xl/workbook.xml")) throw new Error("ファイルが壊れているか、中身が拡張子と違うため読めません");
  const sheets = [];
  let date1904 = false;
  parseXml(files.get("xl/workbook.xml"), {
    open: (name, attributes) => {
      if (name === "sheet") sheets.push({ name: attributes.name, hidden: Boolean(attributes.state) && attributes.state !== "visible", rid: attributes["r:id"] ?? attr(attributes, "id") });
      if (name === "workbookPr") date1904 = ["1", "true"].includes(attributes.date1904);
    },
  });
  const targets = new Map();
  parseXml(files.get("xl/_rels/workbook.xml.rels") ?? "<x/>", {
    open: (name, { Id, Target }) => { if (name === "Relationship") targets.set(Id, Target.startsWith("/") ? Target.slice(1) : path.posix.join("xl", Target)); },
  });
  const strings = sharedStrings(files.get("xl/sharedStrings.xml"));
  const formats = cellFormats(files.get("xl/styles.xml"));
  const output = new Output();
  let found = false;
  for (const { name, hidden, rid } of sheets) {
    const xml = files.get(targets.get(rid));
    if (!xml || output.full) continue; // グラフだけのシートは対象外
    output.add(`【シート: ${name}${hidden ? "（非表示）" : ""}】`);
    found = readSheet(xml, { strings, formats, date1904 }, output) || found;
    output.add("");
  }
  return found ? output.toString() : "";
}

function sharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  let phonetic = 0; // ふりがなは文章に含めない
  let inText = false;
  parseXml(xml, {
    open: (name) => {
      if (name === "si") strings.push("");
      else if (name === "rPh") phonetic++;
      else if (name === "t") inText = true;
    },
    text: (value) => { if (inText && !phonetic) strings[strings.length - 1] += value; },
    close: (name) => {
      if (name === "rPh") phonetic--;
      else if (name === "t") inText = false;
    },
  });
  return strings;
}

const BUILTIN_FORMATS = { 9: "0%", 10: "0.00%", 14: "y/m/d", 15: "d-m-y", 16: "d-m", 17: "m-y", 18: "h:m", 19: "h:m:s", 20: "h:m", 21: "h:m:s", 22: "y/m/d h:m", 45: "m:s", 46: "h:m:s", 47: "m:s" };

/** セルの書式番号ごとに、日付・時刻・割合のどれとして見せるかを返す。 */
function cellFormats(xml) {
  const codes = new Map(Object.entries(BUILTIN_FORMATS).map(([id, code]) => [Number(id), code]));
  // 日本語版で使われる、和暦や「年月日」の組み込み書式
  for (const id of [27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) codes.set(id, "y/m/d");
  for (const id of [32, 33, 34, 35]) codes.set(id, "h:m:s");
  const formats = [];
  let inCells = false;
  if (xml) {
    parseXml(xml, {
      open: (name, attributes) => {
        if (name === "numFmt") codes.set(Number(attributes.numFmtId), attributes.formatCode);
        else if (name === "cellXfs") inCells = true;
        else if (name === "xf" && inCells) formats.push(Number(attributes.numFmtId ?? 0));
      },
      close: (name) => { if (name === "cellXfs") inCells = false; },
    });
  }
  return formats.map((id) => describeFormat(codes.get(id)));
}

export function describeFormat(code = "") {
  // 文字列、エスケープ、色や地域の指定を除いてから、記号の意味を見る。経過時間の [h] は残す
  const plain = code.split(";")[0].replace(/"[^"]*"|\\.|_.|\*./g, "").replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "");
  if (/General|G\/標準/i.test(plain)) return {};
  if (plain.includes("%")) return { percent: (/0\.(0+)%/.exec(plain)?.[1] ?? "").length };
  const elapsed = /\[(h+|m+|s+)\]/i.test(plain);
  const time = /[hs]/i.test(plain);
  const date = !elapsed && (/[ydge]/i.test(plain.replace(/E[+-]/gi, "")) || (/m/i.test(plain) && !time));
  return { ...(date && { date }), ...(time && { time }), ...(elapsed && { elapsed }) };
}

const pad = (n) => String(n).padStart(2, "0");

export function formatNumber(raw, { percent, date, time, elapsed } = {}, date1904 = false) {
  const value = Number(raw);
  if (raw === "" || !Number.isFinite(value)) return raw;
  if (percent !== undefined) return `${(value * 100).toFixed(percent)}%`;
  if (elapsed) {
    const seconds = Math.round(value * 86400);
    return `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  }
  if ((date || time) && value >= 0) {
    // Excelは1900年を誤ってうるう年として数えるため、1900年3月1日より前は1日ずれる
    const days = date1904 ? value + 1462 : value < 60 ? value + 1 : value;
    const at = new Date(Math.round((days - 25569) * 86400) * 1000);
    if (Number.isNaN(at.getTime())) return raw;
    const clock = `${at.getUTCHours()}:${pad(at.getUTCMinutes())}${at.getUTCSeconds() ? `:${pad(at.getUTCSeconds())}` : ""}`;
    return [date && `${at.getUTCFullYear()}/${at.getUTCMonth() + 1}/${at.getUTCDate()}`, time && clock].filter(Boolean).join(" ");
  }
  // 0.1+0.2 のような計算の誤差は、Excelの表示と同じ15桁に丸めて消す
  return String(Number(value.toPrecision(15)));
}

const columnIndex = (ref) => [...ref.replace(/\d+$/, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function readSheet(xml, { strings, formats, date1904 }, output) {
  let row = [];
  let rowNumber = 0;
  let cell = null;
  let field = null;
  let phonetic = 0;
  let found = false;
  const value = ({ type, style, v, inline, formula }) => {
    if (type === "s") return strings[Number(v)] ?? "";
    if (type === "inlineStr") return inline;
    if (type === "b") return v === "1" ? "TRUE" : "FALSE";
    if (type === "str" || type === "e" || type === "d") return v;
    if (v === "" && formula) return `=${formula}`; // 計算結果が保存されていない
    return formatNumber(v, formats[style], date1904);
  };
  parseXml(xml, {
    open: (name, attributes) => {
      if (name === "row") {
        row = [];
        rowNumber = Number(attributes.r) || rowNumber + 1;
      } else if (name === "c") cell = { index: attributes.r ? columnIndex(attributes.r) : row.length, type: attributes.t, style: Number(attributes.s ?? 0), v: "", inline: "", formula: "" };
      else if (name === "rPh") phonetic++;
      else if (cell) field = { v: "v", f: "formula", t: "inline" }[name] ?? field;
    },
    text: (text) => { if (cell && field && !phonetic) cell[field] += text; },
    close: (name) => {
      if (name === "rPh") phonetic--;
      else if (["v", "f", "t"].includes(name)) field = null;
      else if (name === "c") {
        const text = String(value(cell)).replace(/\s*\n\s*/g, " ").trim();
        if (text) {
          if (cell.index - row.length < MAX_BLANK_COLUMNS) while (row.length < cell.index) row.push("");
          row.push(text);
        }
        cell = null;
      } else if (name === "row" && row.length) {
        found = true;
        output.add(`${rowNumber}行: ${row.join(" | ")}`);
      }
    },
  });
  return found;
}
