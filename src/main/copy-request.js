// 貼り付けて使う文を頼まれたときの、見分け方とAIへの指示。
import { CHARACTER_LABELS, CHARACTER_LIMITS } from "./character.js";
import { fence, formatCharacter, parseCharacter } from "./character-text.js";

const OUTPUT = "(?:出し|出力|書き|書い|まとめ|作っ|作り|答え|返し|見せ|ちょうだい|頂戴|ください|下さい|くれ|お願い|ほしい|欲しい|して|にし)";
const PASTE = new RegExp(`(?:コピペ|コピー|貼り付け|貼りつけ|はりつけ|ペースト)(?:でき|しやす|し易|用|られ|やす|で(?!き)).{0,20}${OUTPUT}|(?:コードブロック|枠)(?:の中)?(?:に|で)(?:入れ|囲)`);
const SHEET = new RegExp(`(?:キャラ(?:クター)?|人物).{0,12}(?:設定|プロフィール).{0,15}(?:出し|出力|書き出|書いて|まとめ|作っ|作り|ちょうだい|お願い)`);
const CHANGE = /直し|変え|変更|足し|加え|追加|削|消し|短く|長く|増や|減ら|にして|もっと|やっぱり/;
const REFUSE = /(?:出さ|まとめ|作ら|書か|囲ま|入れ)(?:ないで|なくて)/;

/** 直前の返事が、欄ごとに分けたキャラクターの設定だったか。 */
const wroteSheet = (message) => message?.role === "assistant" && Object.keys(parseCharacter(message.content ?? "").values).length >= 2;

/** 最後の発言が、貼り付けて使う文（paste）か、キャラクターの設定（character）を頼むものか。どちらでもなければ null。 */
export function copyRequest(messages) {
  const { content } = messages.at(-1);
  if (REFUSE.test(content)) return null;
  if (SHEET.test(content) || (wroteSheet(messages.at(-2)) && (CHANGE.test(content) || PASTE.test(content)))) return "character";
  return PASTE.test(content) ? "paste" : null;
}

const PASTE_PROMPT = `【貼り付け用の出力】
ユーザーは、返事の一部をそのままコピーして、別の場所に貼り付けます。
- 貼り付ける文だけを、\`\`\` の行と \`\`\` の行で囲む。貼り付ける場所が分かれるときは、場所ごとに囲みを分け、囲みの前の行に「**件名**」のような名前を書く
- 囲みの中には、貼り付ける文の全体を省略せずに書く。あいさつ、説明、感想は入れない
- 囲みの外は、短い1文だけにする。囲みのない返事はしない
- 「コピペできるように出して」とだけ頼まれたら、直前の返事の中身を囲んで出す`;

// 見本は、欄の名前と囲みの形だけを示す。内容の例を書くと、小さいモデルがそのまま写す
const CHARACTER_FORM = Object.entries(CHARACTER_LABELS).map(([key, label]) => `**${label}**\n\`\`\`\n（${CHARACTER_LIMITS[key].toLocaleString("ja-JP")}文字まで）\n\`\`\``).join("\n\n");
const CHARACTER_PROMPT = `【キャラクターの設定の出力】
ユーザーは、キャラクターの設定を、アプリの登録欄に貼り付けます。次の形のとおりに、欄の名前と \`\`\` の囲みを並べて書きます。

${CHARACTER_FORM}

- 囲みの中の「（…文字まで）」は、実際の内容に置き換える。文字数は上限を超えない
- 「${CHARACTER_LABELS.name}」には、名前だけを書く
- 「${CHARACTER_LABELS.speech}」には、一人称、相手の呼び方、語尾を書く
- 「${CHARACTER_LABELS.style}」には、返事の長さや、答え方の決まりを書く
- 「${CHARACTER_LABELS.examples}」は、ユーザーの発言（「ユーザー: 」で始まる行）と、キャラクターの返事の行を交互に並べる。行の初めには、「${CHARACTER_LABELS.name}」に書いた名前をそのまま使う
- 会話で決まった内容を使う。すでに設定があるキャラクターなら、頼まれた変更のほかは、言葉を変えずに書き写す
- 決まっていない欄は、名前も囲みも書かない。新しく考えるように頼まれたときは、全部の欄を考えて書く
- 囲みの中には、キャラクターの返事ではなく、設定の説明を書く。囲みの外は、短い1文だけにする`;

/** 設定を出させるときは、口調が設定の文に混ざらないよう、キャラクターとしては話させず、登録した内容を資料として渡す。 */
export const registeredSheet = (character) => `【登録してあるキャラクターの設定】\nユーザーが、今話しているキャラクターとして登録した内容です。あなたはこのキャラクターとしては話しません。\n${formatCharacter(character)}`;

/** 依頼の前に、出力の形を書き添える。依頼を後に置くのは、小さいモデルが形の説明のほうに返事をするのを防ぐため。 */
export function withCopyPrompt(kind, question) {
  const prompt = { paste: PASTE_PROMPT, character: CHARACTER_PROMPT }[kind];
  return prompt ? `${prompt}\n\n上の形で、次の依頼に今すぐ答えてください。\n\n依頼: ${question}` : question;
}

const SHORT_REPLY = 40; // これより短い返事は、聞き返しや断りとみなす

/** 頼んだ形になっていない返事を直す。小さいモデルは、囲みを忘れたり、終わりの記号を文の後ろに続けて書いたりする。 */
export function tidyReply(kind, text) {
  if (!kind) return text;
  const marks = text.match(/```/g)?.length ?? 0;
  if (marks) return text.replace(/^(.*[^`\s].*?)```[ \t]*$/gm, (line, before) => (before.includes("`") ? line : `${before}\n\`\`\``));
  const plain = text.trim();
  if (kind !== "paste" || plain.length < SHORT_REPLY || /[?？]$|(?:教えて|聞かせて|指定して|お聞かせ)ください。?$/.test(plain)) return text;
  return fence(plain.replace(/\*\*(.+?)\*\*/g, "$1"));
}
