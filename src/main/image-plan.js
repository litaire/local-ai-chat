import { echoes } from "./echo.js";
import { imageIntent } from "./image-request.js";

// 「背景を夜にして」のような頼みごとを、前の画像の説明と合わせて、完成した画像の説明にする。
export const MAX_PLAN_PROMPT = 1200;

export const PLAN_PROMPT = `あなたは、画像の説明を書き直す係です。「前の画像の説明」に「直したいところ」を反映した、新しい画像の完成した説明を prompt に書きます。
- 変えないものはすべてそのまま残し、変えるところだけを直す。変更の指示ではなく、完成した画像を説明する
- 「直したいところ」が複数あれば、すべて反映する。「主役の見た目」に書いてある髪や服なども、頼まれたら書き換える。前と違うことを両方は書かない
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

export const MERGE_PROMPT = `あなたは、画像の説明をまとめる係です。ユーザーが順番に頼んだ内容を最初から最後まで読み、すべての条件を合わせた、画像の完成した説明を prompt に書きます。
- 頼まれた条件を1つも落とさない。人物、表情、髪、服、物、場所、季節、時間、画風、構図を見落とさない。画風も必ず書く
- 同じことについて後から変えたものは、新しいほうだけを書く
- やめたものや、なしにしたものは、どちらにも書かない。「帽子なし」「帽子をかぶっていない」のようにも書かない
- ユーザーが頼んでいない物を足さない。人物の年齢や性別を変えたり、省いたりしない
- 「〜に変えて」のような頼みごとの言葉ではなく、完成した画像を説明する。前置きは書かない
- ユーザーと同じ言語で書く

例
1. 庭にいる白い猫 2. 油絵風にして 3. 赤い首輪を付けて 4. 夜にして、猫を3匹に増やして 5. 首輪はなしで
→ 夜の庭にいる3匹の白い猫、油絵風`;

export const mergeQuestion = (requests) => `【頼んだ内容（古い順）】\n${requests.map((text, i) => `${i + 1}. ${text}`).join("\n")}`;

export const CHAT_IMAGE_PROMPT = `あなたは、会話の内容から画像の説明を作る係です。会話で決まった見た目の条件を合わせて、1枚の画像の完成した説明を prompt に書きます。
- 人物、服、表情、場所、時間、画風など、絵に描けることだけを書く。後から変わったものは、新しいほうを書く
- 会話に出ていない物を足さない。人物の年齢や性別を変えたり、省いたりしない
- 会話の説明や前置きは書かない
- 会話と同じ言語で書く`;

/** AIが、書き方の指示をそのまま書き写したか。 */
export const isEcho = (prompt) => [PLAN_PROMPT, MERGE_PROMPT, CHAT_IMAGE_PROMPT].some((source) => echoes(prompt, source));

/** messages の中で、いちばん新しい画像。以前の版の画像には指示の記録がないため、頼んだ文章で補う。 */
export function previousImage(messages) {
  const index = messages.findLastIndex((m) => m.image);
  if (index < 0) return null;
  const { image } = messages[index];
  const asked = messages.slice(0, index).findLast((m) => m.role === "user")?.content ?? "";
  const requests = image.requests ?? [asked];
  return { ...image, prompt: image.prompt && !isEcho(image.prompt) ? image.prompt : requests.join("\n"), requests };
}

/**
 * 頼んだ内容を、古い順に集める。image があれば、その画像に至るまでの分。省くと、この会話で頼んだことすべて。
 * 指示を丸ごと書き直していたら（whole は、その位置）、そこから先だけにする。途中で止めて、まだ画像になっていない依頼も含める。
 */
export function imageRequests(messages, image) {
  const last = messages.findLastIndex((m) => m.image);
  const later = image && messages[last]?.image.file !== image.file ? [] : messages.slice(last + 1)
    .filter((m, i, rest) => m.role === "user" && !m.ask && rest[i + 1]?.imageSize && !rest[i + 1].error).map((m) => m.content);
  const asked = image ? image.requests.slice(image.whole ?? 0) : everyRequest(messages);
  // 0.14.0では、「まとめて」という頼みも画像の依頼として残っていることがある
  return [...asked, ...later].filter((text) => imageIntent(text) !== "summarize");
}

/** 新しく作った画像は前の依頼を引き継がないため、すべての画像の記録を合わせる。 */
function everyRequest(messages) {
  let all = [];
  messages.forEach((m, index) => {
    if (!m.image) return;
    const { requests, whole } = previousImage(messages.slice(0, index + 1));
    if (whole) all = requests.slice(whole);
    else all.push(...requests.filter((text) => !all.includes(text)));
  });
  return all;
}

const MAX_RECORDS = 30;

/** 会話の中で作った画像の記録。AIへの指示に入れる。 */
export function imageRecord(messages) {
  const image = previousImage(messages);
  if (!image) return "";
  const requests = imageRequests(messages.slice(0, -1)).slice(-MAX_RECORDS);
  return `この会話で作った画像について、アプリが残した記録です。
ユーザーが画像に頼んだ内容（古い順）:
${requests.map((text, i) => `${i + 1}. ${text}`).join("\n")}

いちばん新しい画像の説明:
${image.prompt}`;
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
