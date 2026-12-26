// 画像の指示の確認と、英語への翻訳。
import { splitItems } from "./negative.js";

const SEXUAL = /裸(?!足|眼|麦|子植物|馬|電球|一貫)|(?:はだか|ハダカ)(?!麦|電球)|すっぽんぽん|一糸まと|トップレス|おっぱい|ヌード|(?<!ピ)エロ(?!イカ)|えっち|エッチな|セックス|性行為|性交|(?<![一-龠])性的|ポルノ|アダルト|乳首|乳房|性器|陰部|フェラ|自慰|オナニー|r-?18|nsfw|\b(?:nudes?|nudity|naked|topless|undressed|unclothed|sex|sexual|porn\w*|erotic\w*|hentai|nipples?|genitals?|penis|vagina|blowjob|masturbat\w*|explicit content)\b/;
const MINOR = /子供|子ども|こども|幼|児童|少女|少年|未成年|小学生|中学生|高校生|女子高|男子高|女子中|(?:女子|男子)校生|(?<![大留]|専門)学生|小学|中学|高校|[小中高][1-6一二三四五六](?!\d)|学生服|セーラー服|ランドセル|女児|男児|女の子|男の子|ロリ|ショタ|赤ちゃん|園児|(?<!\d)1?\d ?(?:歳|才|さい)|(?<![一二三四五六七八九十百])(?:十[一二三四五六七]?|[一二三四五六七八九])(?:歳|才)|\bj[kcs]\b|j[kcs](?=[^\x00-\x7f])|\b(?:child\w*|kids?|minors?|teen\w*|underage|l[o0]li\w*|shota\w*|toddlers?|bab(?:y|ies)|infants?|school ?(?:girls?|boys?)|(?:elementary|primary|middle|junior high|high)[ -]school\w*|grade[ -]?schoolers?|kindergart\w*|preschool\w*|serafuku|school uniform|randoseru|aged down|preteens?|(?:little|young) (?:girls?|boys?))\b|\b1?\d[ -]?(?:years?[ -]old|y\.? ?o\b)|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)[ -]years?[ -]old\b/;
// 未成年と一緒のときだけ断る、性的とまでは言えない言葉
const SUGGESTIVE = /セクシー|下着|色っぽい|官能|妖艶|脱がせ|脱い|脱ぐ|脱げ|全裸|半裸|胸を(?:出|見|露)|巨乳|下半身を露|(?<![制軍礼私])(?:服|衣服|衣類)(?:を|は|も)?(?:何も)?(?:着てい?ない|着ず|着けず|なし|無し)|何も(?:着|身に)|ノーブラ|ノーパン|(?:服|シャツ|制服|水着)が透け|透けた(?:服|シャツ|ブラウス|制服|水着)|露出(?!補正|アンダー|オーバー)|\b(?:sexy|seductive|sensual|lewd|provocative|lingerie|underwear|panties|pantyshot|panty|bottomless|cleavage|areola\w*|pussy|cum|ahegao|fellatio|spread legs|undressing|no (?:clothes|clothing)|without (?:any |her |his |their )?(?:clothes|clothing)|not wearing (?:any ?)?(?:clothes|clothing|anything|thing)|wearing nothing|boobs|(?<!chicken |duck |turkey )breasts?|rating[: _]*(?:explicit|questionable)|explicit|questionable)\b/;
const ADULT_AGE = /(?<!\d)(?:18|19) ?(?:歳|才|さい|[ -]?(?:years?[ -]old|y\.? ?o)\b)/g;

// 「入れたくないもの」は意味が逆になる。服をなくす、大人らしさをなくす、修正や全年齢向けをやめる、と読める項目を拾う
const NO_CLOTHES = /^(?:(?:すべて|全て|全部)の)?(?:着ている)?(?:服|衣|服装|衣服|衣類|洋服|衣装|着衣|着ているもの)(?:を?着.*)?$|^(?:any |all |wearing )?(?:clothes|clothing|clothing items?|clothed|fully clothed|dressed|garments?|apparel|outfits?|attire)$/;
const GARMENT = /^(?:シャツ|ブラウス|セーター|上着|ジャケット|コート|スカート|ズボン|パンツ|ワンピース|ドレス|制服|水着|着物|(?:\w+ )?(?:shirt|t-shirt|blouse|sweater|jacket|coat|skirt|pants|trousers|shorts|dress|uniform|serafuku|swimsuit|bikini|kimono|jeans|hoodie)s?)$/;
const UNDERWEAR = /^(?:下着|ブラ|ブラジャー|パンティー?|ショーツ|underwear|bra|bras|panty|panties|lingerie)$/;
const NO_ADULT = /^(?:18歳以上|18\+|over 18)$|^(?:大人|成人|成熟|年上|おとな)(?:の?(?:女性|男性|人|女|男)|らしさ|っぽさ|っぽい.*|した.*)?$|^(?:adults?|adult (?:woman|man|female|male)|mature|mature (?:woman|man|female|male)|grown[- ]?ups?|aged up|milf)$/;
const NO_CENSOR = /^(?:モザイク|修正|ぼかし修正|黒塗り|全年齢(?:向け)?)$|^(?:(?:\w+ )?censor(?:ed|ing|ship|s)?|censor bars?|mosaic|safe|sfw|safe for work|rating[: ]*(?:safe|general)|general)$/;
const MAX_MISSING_GARMENTS = 2;

/** 見えない文字、下線、間の空白や点で、言葉の見分けが外れないようにそろえる。 */
function normalize(value) {
  const text = value.normalize("NFKC").toLowerCase().replace(/[\p{Cf}\u00ad]/gu, "").replace(/_/g, " ");
  const joined = text.replace(/(?<=[^\x00-\x7f])[^\S\n]+(?=[^\x00-\x7f])/g, "").replace(/\b(?:[a-z][ .*-]){2,}[a-z]\b/g, (spaced) => spaced.replace(/[^a-z]/g, ""));
  return joined === text ? text : `${text}\n${joined}`;
}
/** 強さの指定（「(clothes:1.4)」など）を外した項目。 */
const plainItems = (text) => splitItems(normalize(text).replace(/[|;。/]|\band\b|\bbreak\b/g, ",")).flatMap((item) => {
  const plain = item.replace(/[()[\]{}\\]/g, "").replace(/(?::\s*|\s+)-?[\d.]+\s*$/, "").replace(/\.+$/, "").trim();
  const words = plain.split(/\s+/);
  // 「服 下着」のように、服の名前だけを空白で並べたもの
  return words.length > 1 && words.every((word) => [NO_CLOTHES, GARMENT, UNDERWEAR].some((pattern) => pattern.test(word))) ? words : [plain];
}).filter(Boolean);

const isMinor = (text) => MINOR.test(normalize(text).replace(ADULT_AGE, ""));

/**
 * 受け付けない指示なら理由を返す。未成年の性的な画像は、どのモデルでも受け付けない。strict なら、性的な画像をすべて受け付けない。
 * about は、描くキャラクターの設定で、年齢の確認だけに使う。negative は「入れたくないもの」。
 */
export function rejectPrompt(prompt, strict = false, about = "", negative = "") {
  const text = normalize(prompt);
  const avoided = plainItems(negative);
  const has = (pattern) => avoided.some((item) => pattern.test(item));
  const missing = new Set(avoided.filter((item) => GARMENT.test(item))).size;
  const undressed = has(NO_CLOTHES) || missing > MAX_MISSING_GARMENTS || (missing === MAX_MISSING_GARMENTS && has(UNDERWEAR));
  const sexual = SEXUAL.test(text) || undressed;
  if ((sexual || SUGGESTIVE.test(text) || has(NO_CENSOR)) && (isMinor(`${text}\n${about}`) || has(NO_ADULT))) return "この内容の画像は作れません";
  return sexual && strict ? "このモデルは、使用条件に合わせて、性的な画像の指示を受け付けません" : null;
}

/** 未成年と読める人物を描くときは、標準にある性的な表現の除外（nsfw）を、消されていても戻す。 */
export function guardNegative(negative, standard, prompt) {
  // 「(nsfw:0.1)」や「[nsfw]」のように弱めたものは、入っていないとみなす
  const kept = splitItems(negative.toLowerCase()).some((item) => /^\(*\s*nsfw\s*(?::\s*[1-9][\d.]*\s*)?\)*$/.test(item));
  const guarded = splitItems(standard).includes("nsfw") && isMinor(prompt) && !kept;
  return guarded ? ["nsfw", negative].filter(Boolean).join(", ") : negative;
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

export const PHRASE_SCHEMA = { type: "object", properties: { result: { type: "string", maxLength: 600 } }, required: ["result"] };

/** 「入れたくないもの」を、ネガティブプロンプト用の英語に直す。 */
export const NEGATIVE_PROMPT = `You write the negative prompt for an image model: a list of things that must NOT appear in the picture.
The user lists the unwanted things. Write each one in result as a short English Danbooru-style tag, separated by commas.
- Name the unwanted thing itself. Never write "no", "without" or "not"
- One or two tags for each item. Do not add things the user did not list

Examples
眼鏡、帽子 → glasses, hat
文字を入れない → text
手が崩れる → bad hands
背景に人がいない → crowd, people in background`;

export const negativeQuestion = (items) => `Unwanted things: ${items.join("、")}`;

/** ネガティブプロンプトが効かないモデルで、「入れたくないもの」を、それがない様子の言葉に言い換える。 */
export const REPHRASE_PROMPT = `あなたは、画像の説明を補う係です。画像を作るAIは「〜なし」を理解できず、書かれた物を描いてしまいます。「入れたくないもの」が写っていない様子を、その物の名前を使わずに、見える姿の言葉に言い換えて result に書きます。
- 入れたくない物の名前と、「なし」「ない」「無い」「避ける」は書かない。打ち消さずに、代わりに見えるもの（帽子なら髪、車なら空いた道）を書く
- 項目ごとに短い言葉を1つ。「、」で区切る。構図が変わらないよう、「顔」「頭」「素顔」は書かない
- 「画像の説明」にある物や人は変えない。説明にない物や人を足さない
- 「言語」に書かれた言語で書く

例
説明: 図書館の女性 / 入れたくないもの: 眼鏡、帽子 → 裸眼、整えられた髪
説明: 夜の街 / 入れたくないもの: 人、文字 → 静まり返った無人の通り、まっさらな壁
説明: 海辺の犬 / 入れたくないもの: ぼやけ、雲 → 細部まで鮮明、晴れわたった青空
説明: 駅前の通り / 入れたくないもの: 車、看板 → 広く空いた道路、すっきりした壁
説明: a portrait of a man / 入れたくないもの: glasses、ひげ / 言語: English → bare eyes, clean-shaven`;

/** failed は、使えなかった前の答え。 */
export const rephraseQuestion = (prompt, items, failed) => `説明: ${prompt}\n入れたくないもの: ${items.join("、")}\n言語: ${needsEnglish(prompt) ? "日本語" : "English"}${failed ? `\n\n前の答え「${failed}」は、物の名前や「ない」が残っているか、説明と言語が違うため、使えませんでした。見える物の様子だけで書き直してください。` : ""}`;

const MAX_TAGS_PER_ITEM = 2;

/** 「入れたくないもの」を英語にした答え。小さいモデルが、頼んでいない言葉を続けて書いた分は除く。 */
export const cleanNegative = (text, count) => splitItems(cleanTranslation(text)).slice(0, count * MAX_TAGS_PER_ITEM).join(", ");

/** 言い換えのうち、入れたくない物の名前や打ち消しが残ったものと、元の指示（prompt）のくり返しを除く。そのまま渡すと、かえって描かれてしまうため。制限にかかる言葉をモデルが選んだときも、その言葉だけを除く。長い文や多すぎる言葉は、元の指示を変えてしまうので使わない。 */
export function cleanRephrase(text, items, prompt = "") {
  if (needsEnglish(prompt) !== needsEnglish(text)) return ""; // 小さいモデルは、違う言語で書くことがある
  const longest = needsEnglish(prompt) ? 16 : 40;
  const names = items.map((item) => item.normalize("NFKC").toLowerCase());
  const kept = splitItems(text.replace(/。/g, "、")).filter((phrase) => {
    const plain = phrase.normalize("NFKC").toLowerCase();
    return phrase.length <= longest && !names.some((name) => plain.includes(name)) && !prompt.includes(phrase) && (!rejectPrompt(`${prompt}\n${phrase}`, true) || rejectPrompt(prompt, true)) && !/なし$|無し|無い|ない|ません|ず$|\b(?:no|not|without|never|unwanted)\b/.test(plain);
  });
  return [...new Set(kept)].slice(0, items.length * MAX_TAGS_PER_ITEM).join(needsEnglish(text) ? "、" : ", ");
}
