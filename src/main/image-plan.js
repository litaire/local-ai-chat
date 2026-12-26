// 「背景を夜にして」のような頼みごとを、前の画像の説明と合わせて、完成した画像の説明にする。
export const MAX_PLAN_PROMPT = 1200;

export const PLAN_PROMPT = `あなたは、画像の説明を書き直す係です。「前の画像の説明」に「直したいところ」を反映した、新しい画像の完成した説明を prompt に書きます。
- 変えないものはすべてそのまま残し、変えるところだけを直す。変更の指示ではなく、完成した画像を説明する
- ユーザーが頼んでいない物を足さない。人物の年齢や性別を変えたり、省いたりしない
- 「画像を作成してください」のような前置きや依頼の言葉は書かない
- ユーザーと同じ言語で書く`;

export const PLAN_SCHEMA = {
  type: "object",
  properties: { prompt: { type: "string", maxLength: MAX_PLAN_PROMPT } },
  required: ["prompt"],
};

export const planQuestion = (previous, content) => `【前の画像の説明】\n${previous}\n\n【直したいところ】\n${content}`;

/** 会話用のモデルがなく書き直せないときは、前の説明の後に頼みごとを続ける。 */
export const joinPrompts = (previous, content) => (previous ? `${previous}\n${content}` : content);

/** messages の中で、いちばん新しい画像。以前の版の画像には指示の記録がないため、頼んだ文章で補う。 */
export function previousImage(messages) {
  const index = messages.findLastIndex((m) => m.image);
  if (index < 0) return null;
  const { image } = messages[index];
  const asked = messages.slice(0, index).findLast((m) => m.role === "user")?.content ?? "";
  return { ...image, prompt: image.prompt ?? asked, requests: image.requests ?? [asked] };
}

/**
 * 「チャット」と「画像」のどちらの画面に出すか。画面を分ける前（0.14.0まで）の会話には kind がないため、
 * 画像だけのやり取りなら「画像」に、文章での返事があるものとプロジェクトの中のものは「チャット」に出す。
 */
export function chatKind({ kind, projectId, messages }) {
  if (kind) return kind;
  const replies = messages.filter((m) => m.role === "assistant");
  return !projectId && replies.some((m) => m.image) && !replies.some((m) => m.content?.trim()) ? "image" : "chat";
}
