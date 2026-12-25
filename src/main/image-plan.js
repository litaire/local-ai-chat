// 会話の中の依頼を、文章での回答、新しい画像、前の画像の調整に見分ける。
import { canMakeImage } from "./image-request.js";

const MAX_CONTEXT_MESSAGES = 6;
const MAX_CONTEXT_LENGTH = 600;
export const MAX_PLAN_PROMPT = 1200;

export const PLAN_PROMPT = `あなたは、会話アプリの振り分け役です。ユーザーの最後の発言を読み、次のどれにするかを決めます。
- answer: 質問、相談、感想、お礼など、文章で答えるもの。画像の作り方や、前の画像についての質問も含む
- new: 新しい画像を作る依頼
- adjust: 前に作った画像を直す依頼（色、背景、服、表情、画風、構図などの変更や追加）

new と adjust では、prompt に、画像の完成した説明を書きます。
- new: 依頼の内容だけを書く。会話の中の言葉を指しているときは、具体的な言葉に置き換える
- adjust: 「前の画像の説明」のうち、変えないものはすべてそのまま残し、変えるところだけを直した説明を書く。変更の指示ではなく、完成した画像を説明する
- ユーザーが頼んでいない物を足さない。人物の年齢や性別を変えたり、省いたりしない
- 「画像を作成してください」のような前置きや依頼の言葉は書かない
- ユーザーと同じ言語で書く
answer では、prompt を空にします。`;

export const planSchema = (actions) => ({
  type: "object",
  properties: { action: { enum: actions }, prompt: { type: "string", maxLength: MAX_PLAN_PROMPT } },
  required: ["action", "prompt"],
});

const shorten = (text) => (text.length > MAX_CONTEXT_LENGTH ? `${text.slice(0, MAX_CONTEXT_LENGTH)}…` : text);

/** 最後のユーザーの発言より前に作った、いちばん新しい画像。以前の版の画像には指示の記録がないため、頼んだ文章で補う。 */
export function previousImage(messages) {
  const index = messages.findLastIndex((m) => m.image);
  if (index < 0) return null;
  const { image } = messages[index];
  const asked = messages.slice(0, index).findLast((m) => m.role === "user")?.content ?? "";
  return { ...image, prompt: image.prompt ?? asked, requests: image.requests ?? [asked] };
}

/** 振り分けが必要なら選べる行動を、文章で答えるだけなら null を返す。forced は、必ず画像にするとき。 */
export function planActions(messages, forced) {
  const previous = previousImage(messages.slice(0, -1));
  if (forced) return previous ? ["new", "adjust"] : ["new"];
  if (!previous && !canMakeImage(messages.at(-1))) return null;
  return previous ? ["answer", "new", "adjust"] : ["answer", "new"];
}

export function planQuestion(messages) {
  const previous = previousImage(messages.slice(0, -1));
  const talk = messages.slice(0, -1).slice(-MAX_CONTEXT_MESSAGES)
    .map((m) => (m.role === "user" ? `ユーザー: ${shorten(m.content)}` : m.image ? "AI: （画像を作成しました）" : m.content ? `AI: ${shorten(m.content)}` : null)).filter(Boolean);
  return [
    talk.length && `【これまでの会話】\n${talk.join("\n")}`,
    previous && `【前の画像の説明】\n${previous.prompt}`,
    `【ユーザーの最後の発言】\n${messages.at(-1).content}`,
  ].filter(Boolean).join("\n\n");
}
