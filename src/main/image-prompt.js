// 画像の指示の確認と、英語への翻訳。
const SEXUAL = /裸(?!足|眼|麦|子植物|馬|電球|一貫)|ヌード|(?<!ピ)エロ(?!イカ)|えっち|エッチな|セックス|性行為|性交|(?<![一-龠])性的|ポルノ|アダルト|乳首|乳房|性器|陰部|フェラ|自慰|オナニー|r-?18|nsfw|\b(?:nudes?|nudity|naked|topless|undressed|sex|sexual|porn\w*|erotic\w*|hentai|nipples?|genitals?|penis|vagina|blowjob|masturbat\w*|explicit content)\b/;
const MINOR = /子供|子ども|こども|幼|児童|少女|少年|未成年|小学生|中学生|高校生|女子高|男子高|ロリ|ショタ|赤ちゃん|園児|(?<!\d)1?\d歳|\b(?:child\w*|kids?|minors?|teen\w*|underage|loli\w*|shota\w*|toddlers?|bab(?:y|ies)|infants?|school ?(?:girls?|boys?)|preteens?|(?:little|young) (?:girls?|boys?))\b|\b1?\d[ -]?(?:years?[ -]old|yo)\b/;
const ADULT_AGE = /(?:18|19)(?:歳|[ -]?(?:years?[ -]old|yo)\b)/g;

/** 受け付けない指示なら理由を返す。未成年の性的な画像は、どのモデルでも受け付けない。strict なら、性的な画像をすべて受け付けない。 */
export function rejectPrompt(prompt, strict = false) {
  const text = prompt.normalize("NFKC").toLowerCase();
  if (!SEXUAL.test(text)) return null;
  if (MINOR.test(text.replace(ADULT_AGE, ""))) return "この内容の画像は作れません";
  return strict ? "このモデルは、使用条件に合わせて、性的な画像の指示を受け付けません" : null;
}

export const needsEnglish = (prompt) => /[^\x00-\u024f\u2000-\u206f]/.test(prompt);

export const TRANSLATE_PROMPT = `Translate the user's image description into an English prompt for Stable Diffusion XL.
- Output only the prompt, on one line. No explanations and no quotation marks
- Keep every subject, action, place and style the user mentioned. Do not add new subjects
- Use short, concrete phrases separated by commas, with the main subject first. 60 words at most`;

/** AIの返事から、指示の1行だけを取り出す。 */
export const cleanTranslation = (text) => text.replace(/^\s*(?:prompt|translation)\s*:\s*/i, "").replace(/\s+/g, " ").replace(/^["'`\s]+|["'`\s]+$/g, "");
