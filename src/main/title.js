// 会話の内容から付ける、一覧の題。
import { stripRecord } from "./echo.js";

export const TITLE_PROMPT = `あなたは、会話の一覧に出す題を付ける係です。内容を読み、何の話かがひと目でわかる題を title に書きます。
- 15文字前後の短い言葉にする。文にせず、「です」「ます」「。」や、かぎかっこは付けない
- 「〜について」「〜の質問」「会話」「画像」のような、どれにも当てはまる言葉は書かない
- 「画像の指示」なら、描いた人や物と場面を書く
- 内容にないことは書かない。質問には答えない
- ユーザーと同じ言語で書く

例
ユーザー: 明日の天気を調べて → 明日の天気
ユーザー: Pythonでcsvを読んで合計を出すにはどうすればいい？ → PythonでCSVを集計
画像の指示: 公園のベンチに座って笑っている女の子、水彩画風 → 公園で笑う女の子`;

export const TITLE_SCHEMA = { type: "object", properties: { title: { type: "string", maxLength: 60 } }, required: ["title"] };

const MAX_TEXT = 400;
const cut = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

/** 題を付けるために読ませる内容。長い会話では、初めと終わりの発言だけを使う。 */
export function titleQuestion({ kind, messages }) {
  const asked = messages.filter((m) => m.role === "user" && !m.ask && m.content.trim()).map((m) => m.content.trim());
  const picked = asked.length > 5 ? [...asked.slice(0, 3), ...asked.slice(-2)] : asked;
  if (!picked.length) return "";
  if (kind === "image") return picked.map((text) => `画像の指示: ${cut(text)}`).join("\n");
  const reply = stripRecord(messages.find((m) => m.role === "assistant" && !m.greeting && m.content?.trim())?.content ?? "").trim();
  return [...picked.map((text) => `ユーザー: ${cut(text)}`), ...(reply ? [`AIの返答: ${cut(reply)}`] : [])].join("\n");
}

/** モデルの答えを題にする。使えないものは空にする。 */
export function cleanTitle(value) {
  const title = String(value ?? "").trim().split("\n")[0].replace(/^(?:題|題名|タイトル|title)\s*[:：]\s*/i, "").replace(/^[「『"'“\s]+|[」』"'”。.\s]+$/g, "").replace(/\s+/g, " ");
  return title.length <= (/[^\x00-\u024f\u2000-\u206f]/.test(title) ? 30 : 60) ? title : "";
}
