// 返事の文章を、声で読み上げる文に直す。
const MAX_SENTENCE = 120; // 長い文は、声が出るまでの待ちが長くなるため、読点で分ける
const END = /[。！？!?…]+[」』）)"'”’]*|\n+/g;
const FENCE = /```[\s\S]*?(?:```|$)/g;

/** 記号や、読んでも伝わらないものを除く。角括弧と山括弧は、読み上げのモデルが演技の指示として読むため、残さない。 */
export function speakable(text) {
  return text
    .replace(FENCE, " ")
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
    .replace(/https?:\/\/[^\s）」』、。]+/g, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^[ \t]*(?:#{1,6}\s+|>\s*|[-*+・]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^[ \t|:-]*-{3,}[ \t|:-]*$/gm, "")
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_, row) => row.split("|").map((cell) => cell.trim()).filter(Boolean).join("、"))
    .replace(/[（(](?:笑|笑い|泣|汗|照|怒|w+)[）)]/g, "")
    .replace(/[*_`~#[\]<>【】]/g, " ")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f♪]/gu, "")
    .replace(/[ \t　]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/(?<![A-Za-z0-9]) | (?![A-Za-z0-9])/g, "")
    .trim();
}

const hasSound = (text) => /[\p{L}\p{N}]/u.test(text);

function shorten(sentence) {
  const parts = [];
  let rest = sentence;
  while (rest.length > MAX_SENTENCE) {
    const at = Math.max(rest.lastIndexOf("、", MAX_SENTENCE - 1), rest.lastIndexOf(",", MAX_SENTENCE - 1)) + 1 || MAX_SENTENCE;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  return [...parts, rest];
}

/** 文ごとに分ける。 */
function splitSentences(text) {
  const parts = [];
  let from = 0;
  for (const { index, 0: mark } of text.matchAll(END)) {
    parts.push(text.slice(from, index + mark.length));
    from = index + mark.length;
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter(hasSound).flatMap(shorten).filter(hasSound);
}

/**
 * 書いている途中の返事（text）のうち、まだ読んでいない from 以降から、書き終わった文を取り出す。
 * next は、次に渡す from。final なら、最後まで取り出す。
 * eager なら、早く声を出せるよう、最初の文を読点で区切り、書き終わるのを待たずに取り出す。区切ったら、clause を true にする。
 */
export function takeSentences(text, from, { final = false, eager = false } = {}) {
  const rest = text.slice(from);
  let end = final ? rest.length : 0;
  if (!final) {
    const fences = [...rest.matchAll(/```/g)];
    const open = fences.length % 2 ? fences.at(-1).index : rest.length; // 書いている途中のコードは、終わるまで待つ
    // 文の終わりの記号や閉じ括弧が続くことがあるので、次の文字が届くまで待つ
    for (const { index, 0: mark } of rest.slice(0, open).matchAll(END)) if (index + mark.length < rest.length && !insideFence(fences, index)) end = index + mark.length;
  }
  const sentences = end ? splitSentences(speakable(rest.slice(0, end))) : [];
  if (!eager) return { sentences, next: from + end };
  if (sentences.length) {
    const at = clauseEnd(sentences[0]);
    return at ? { sentences: [sentences[0].slice(0, at), sentences[0].slice(at), ...sentences.slice(1)], next: from + end, clause: true } : { sentences, next: from + end };
  }
  const at = /[`|#[(（「『<*\n]/.test(rest) ? 0 : clauseEnd(rest); // 記号の組の途中では区切らない
  return at ? { sentences: [speakable(rest.slice(0, at))], next: from + at, clause: true } : { sentences, next: from + end };
}

const MIN_CLAUSE = 5; // 短すぎると、続きを作る間に声が途切れる
/** 最初に区切れる読点の、次の位置。続きが短いか、なければ 0。 */
function clauseEnd(text) {
  const at = text.indexOf("、", MIN_CLAUSE) + 1;
  return at && text.length - at >= 1 ? at : 0;
}

const insideFence = (fences, index) => fences.filter((fence) => fence.index <= index).length % 2 === 1;

/** 声で話しているときに、会話用のモデルに伝えること。 */
export const SPOKEN_PROMPT = "【今は声での会話】\n返事は声で読み上げられます。1〜3文の短い話し言葉で答えてください。箇条書き、見出し、表、絵文字、記号、かっこ書きの動作は使いません。詳しい説明を頼まれたときだけ、長く話します。相手の言葉は音声を文字にしたものなので、聞き間違いがあれば、文脈から読み取ってください。";
