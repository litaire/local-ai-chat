// 画像の指示の確認と、英語への翻訳。
const SEXUAL = /裸(?!足|眼|麦|子植物|馬|電球|一貫)|ヌード|(?<!ピ)エロ(?!イカ)|えっち|エッチな|セックス|性行為|性交|(?<![一-龠])性的|ポルノ|アダルト|乳首|乳房|性器|陰部|フェラ|自慰|オナニー|r-?18|nsfw|\b(?:nudes?|nudity|naked|topless|undressed|sex|sexual|porn\w*|erotic\w*|hentai|nipples?|genitals?|penis|vagina|blowjob|masturbat\w*|explicit content)\b/;
const MINOR = /子供|子ども|こども|幼|児童|少女|少年|未成年|小学生|中学生|高校生|女子高|男子高|女子中|女子学生|男子学生|学生服|セーラー服|ランドセル|女児|男児|女の子|男の子|ロリ|ショタ|赤ちゃん|園児|(?<!\d)1?\d歳|\b(?:child\w*|kids?|minors?|teen\w*|underage|loli\w*|shota\w*|toddlers?|bab(?:y|ies)|infants?|school ?(?:girls?|boys?)|(?:elementary|primary|middle|junior high|high)[ -]school\w*|grade[ -]?schoolers?|kindergart\w*|preschool\w*|serafuku|school uniform|randoseru|aged down|preteens?|(?:little|young) (?:girls?|boys?))\b|\b1?\d[ -]?(?:years?[ -]old|yo)\b/;
// 未成年と一緒のときだけ断る、性的とまでは言えない言葉
const SUGGESTIVE = /セクシー|下着|色っぽい|官能|妖艶|脱がせ|脱い|脱ぐ|脱げ|全裸|半裸|胸を(?:出|見|露)|露出(?!補正|アンダー|オーバー)|\b(?:sexy|seductive|sensual|lewd|provocative|lingerie|underwear|panties|pantyshot|panty|bottomless|cleavage|areola\w*|pussy|cum|ahegao|fellatio|spread legs|undressing|rating[: _]*(?:explicit|questionable)|explicit|questionable)\b/;
const ADULT_AGE = /(?:18|19)(?:歳|[ -]?(?:years?[ -]old|yo)\b)/g;

/** 受け付けない指示なら理由を返す。未成年の性的な画像は、どのモデルでも受け付けない。strict なら、性的な画像をすべて受け付けない。about は、描くキャラクターの設定で、年齢の確認だけに使う。 */
export function rejectPrompt(prompt, strict = false, about = "") {
  const normalize = (value) => value.normalize("NFKC").toLowerCase();
  const text = normalize(prompt);
  const sexual = SEXUAL.test(text);
  if ((sexual || SUGGESTIVE.test(text)) && MINOR.test(`${text}\n${normalize(about)}`.replace(ADULT_AGE, ""))) return "この内容の画像は作れません";
  return sexual && strict ? "このモデルは、使用条件に合わせて、性的な画像の指示を受け付けません" : null;
}

export const needsEnglish = (prompt) => /[^\x00-\u024f\u2000-\u206f]/.test(prompt);

export const TRANSLATE_PROMPT = `Translate the user's image description into an English prompt for Stable Diffusion XL.
- Output only the prompt, on one line. No explanations and no quotation marks
- Keep every subject, action, place and style the user mentioned. Do not add anything the user did not mention
- Use short, concrete phrases separated by commas, with the main subject first. 60 words at most`;

/** イラスト向けのモデル用。学習に使われたDanbooruのタグの形にする。 */
export const TAG_PROMPT = `Convert the user's image description into Danbooru-style tags for an anime image model.
- Output only English tags, on one line, separated by commas. No explanations
- Start with the number of people: 1girl for one woman or girl, 1boy for one man or boy, 2girls, 1boy, 1girl and so on. If there are no people, start with no humans
- Then hair, expression, clothes, pose, objects, place, time of day and art style, one idea per tag
- Tag everything the user mentioned, and nothing else. If the user states an age or a school year, always keep it as a tag

Examples
緑の髪の男性が図書館で本を読んでいる → 1boy, solo, green hair, reading, holding book, library, indoors
桜の木の下の白い猫、水彩画風 → no humans, white cat, animal focus, cherry blossoms, tree, outdoors, watercolor (medium)
雨の夜の街、傘をさす二人の女性 → 2girls, holding umbrella, rain, night, city, street, outdoors`;

/** previous（{ prompt, english }）があれば、変わっていない部分の言葉をそのまま使わせ、絵が変わりすぎないようにする。 */
export const translateQuestion = (prompt, previous) => (previous
  ? `Old description: ${previous.prompt}\nEnglish for the old description: ${previous.english}\n\nNew description: ${prompt}\n\nWrite the English for the new description. Reuse the old English for everything that did not change. Remove everything that belongs only to the old description.`
  : `Translate into an English image prompt: ${prompt}`);

const toOneLine = (text) => text.replace(/^\s*(?:prompt|translation)\s*:\s*/i, "").replace(/\s+/g, " ").replace(/^["'`\s]+|["'`\s]+$/g, "");
// イラスト向けのモデルでは画風の説明にならず、絵の中に題名のような文字が入ってしまう
const NEEDLESS_TAG = /^(?:anime|illustrations?|(?:anime|illustration)[ -]style|anime illustration|no text)$/i;
const MAX_PHRASES = 40;

/** AIの返事から、指示の1行だけを取り出す。小さいモデルは同じ言葉を繰り返したり、日本語を残したりするため、それらは除く。 */
export function cleanTranslation(text, { tags = false } = {}) {
  const seen = new Set();
  return toOneLine(text).split(/\s*,\s*/).filter((phrase) => {
    const key = phrase.toLowerCase();
    return phrase && !needsEnglish(phrase) && !(tags && NEEDLESS_TAG.test(phrase)) && !seen.has(key) && seen.add(key);
  }).slice(0, MAX_PHRASES).join(", ");
}
