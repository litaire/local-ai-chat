// キャラクターの設定を、欄の名前と枠が並ぶ文章にする処理と、その文章から各欄に分ける処理。
import { CHARACTER_LABELS } from "./character.js";

const KEYS = Object.keys(CHARACTER_LABELS);
/** 枠が付いているときだけ、同じ欄とみなす言い方。枠がない文章では、設定の中の小見出しと見分けられない。 */
const ALIASES = {
  キャラクター名: "name", 性格: "personality", 設定: "personality", 性格設定: "personality", 性格・設定: "personality", 話し方: "speech",
  返答: "style", 返答のルール: "style", 返し方: "style", 外見: "appearance", 容姿: "appearance", 会話の例: "examples", 会話例文: "examples",
  あいさつ: "greeting", 挨拶: "greeting", 最初の挨拶: "greeting",
};
const FENCE = /^\s*(`{3,}|~{3,})\s*([^`]*)$/;
const EMPTY = /^[（(]?(?:空欄|未定|未設定|なし|省略)(?:のまま)?[）)]?$/;

/** 中に ``` があっても終わりを取り違えない長さの枠で囲む。 */
export function fence(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([mark]) => mark.length));
  const mark = "`".repeat(longest + 1);
  return `${mark}\n${text}\n${mark}`;
}

/** 書いてある欄だけを、「**欄の名前**」と枠にして並べる。 */
export const formatCharacter = (character) => KEYS.filter((key) => character[key]?.trim())
  .map((key) => `**${CHARACTER_LABELS[key]}**\n${fence(character[key].trim())}`).join("\n\n");

const bare = (line) => line.replace(/^[\s>#*_\-・■□◆◇●○▼【「『[]+/, "").replace(/^\d+\s*[.)．）、]\s*/, "").replace(/^[\s*_【「『[]+/, "");
const undecorated = (text) => text.replace(/[\s*_】」』\]:：]+$/, "").replace(/\s*[（(][^（）()]*[）)]$/, "").replace(/[\s*_】」』\]:：]+$/, "");

/** 行の全体が欄の名前なら、その欄。文の中に名前が出てくるだけの行は当てはまらない。 */
function labelOf(line, { aliases = false } = {}) {
  const name = undecorated(bare(line));
  return KEYS.find((key) => CHARACTER_LABELS[key] === name) ?? (aliases && Object.hasOwn(ALIASES, name) ? ALIASES[name] : null);
}

/** 「口調：やわらかい」のように、名前と内容が同じ行にあるもの。 */
function inlineLabel(line) {
  const [, name, rest] = /^([^:：]{1,20}?)\s*[:：](.*)$/.exec(bare(line)) ?? [];
  const key = name && labelOf(name);
  return key ? { key, rest: rest.replace(/^\s*\*\*/, "").trim() } : null;
}

/** 枠と、その前に書かれた文に分ける。 */
function splitFences(lines) {
  const fences = [];
  let before = [];
  for (let i = 0; i < lines.length; i++) {
    const [, mark, info] = FENCE.exec(lines[i]) ?? [];
    if (!mark) {
      before.push(lines[i]);
      continue;
    }
    const isEnd = (line) => { const end = line.trim(); return end.length >= mark.length && [...end].every((c) => c === mark[0]); };
    const content = [];
    while (++i < lines.length && !isEnd(lines[i])) content.push(lines[i]);
    fences.push({ before, info: info.trim(), content });
    before = [];
  }
  return fences;
}

function fromFences(lines) {
  return splitFences(lines).flatMap(({ before, info, content }) => {
    const key = labelOf(info, { aliases: true }) ?? before.map((line) => labelOf(line, { aliases: true })).findLast(Boolean);
    return key ? [{ key, text: content.join("\n") }] : [];
  });
}

/** 枠がない文章。欄の名前だけの行か、「名前：内容」の行から、次の欄までを1つの欄とする。 */
function fromHeadings(lines) {
  const parts = [];
  for (const line of lines) {
    if (FENCE.test(line)) continue;
    const key = labelOf(line);
    const inline = key ? null : inlineLabel(line);
    if (key || inline) parts.push({ key: key ?? inline.key, lines: inline ? [inline.rest] : [] });
    else parts.at(-1)?.lines.push(line);
  }
  return parts.map((part) => ({ key: part.key, text: part.lines.join("\n") }));
}

/**
 * 貼り付けた文章を、欄ごとに分ける。values は見つかった欄の内容、repeated は2つ以上あって、どちらを使うか決められない欄。
 * 空の欄は、今の内容を消さないよう、見つからなかったものとして扱う。
 */
export function parseCharacter(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const fenced = fromFences(lines);
  const headed = fenced.length ? [] : fromHeadings(lines);
  // 名前のない枠の中に欄の名前が1つだけあるのは、ある欄の一部（小見出し）
  const partial = lines.some((line) => FENCE.test(line)) && new Set(headed.map(({ key }) => key)).size < 2;
  const parts = (fenced.length ? fenced : partial ? [] : headed)
    .map(({ key, text: value }) => ({ key, text: value.trim() })).filter(({ text: value }) => value && !EMPTY.test(value));
  const values = {};
  const repeated = new Set();
  for (const { key, text: value } of parts) {
    if (key in values && values[key] !== value) repeated.add(key);
    values[key] = key === "name" ? value.replace(/\s+/g, " ") : value;
  }
  return { values, repeated: [...repeated] };
}
