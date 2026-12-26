const REQUEST = /(?:画像|イラスト|絵|写真|ロゴ|壁紙|アイコン|ポスター)[^。\n]{0,10}(?:生成|作成|作って|作り|つくって|描いて|描き|かいて|ほしい|欲しい)|(?:draw|generate|create|make)\b.{0,20}\b(?:image|picture|illustration|photo|logo)/i;

// 「絵に文字を描かないで」のような画像への注文と区別するため、画像そのものを作らないという言い方だけを拾う
const NO_IMAGE = /(?:画像|絵|イラスト)(?:の|を|は|まだ|今は|、)*(?:(?:生成|作成)(?:を|は)?(?:し|せ)|作ら|つくら|描か|出さ)(?:ないで|ず|なくて)|(?:画像|絵|イラスト)(?:の|を|は|まだ|今は|生成|作成)*(?:やめて|不要|いらない)|^(?:まだ|今は|一度|、)*(?:(?:生成|作成)(?:を|は)?(?:し|せ)|作ら|描か)(?:ないで|ず|なくて)|(?:don't|do not|without) (?:generat|creat|draw|mak)\w*(?: (?:an?|any|the))?(?: (?:image|picture)s?)?\s*(?:[,.]|yet|$)/i;
const SUMMARY_WORD = /まとめ|整理|要約|summar/i;
// 「髪をまとめて」と区別するため、まとめる対象が指示のときだけを拾う
const SUMMARIZE = /(?:プロンプト|指示|条件|(?:今|これ|ここ)まで(?:の(?:こと|内容|やり取り|会話))?)(?:文|の内容)?(?:を|だけ|に|、|全部|すべて|一度|いったん|[1１一]つに)*(?:まとめ|整理|要約)|^(?:一度|いったん|全部)?(?:まとめて|要約して|整理して)(?:ください|下さい|ほしい|欲しい|みて)?[。！!]*$|summari[sz]e (?:the |all |my )*(?:prompt|request|condition)/i;
/** 文章で答えてほしいかもしれない言葉。はっきりしないので、会話用のモデルに確かめさせる。 */
const UNSURE = /まとめ|整理|要約|説明|解説|教えて|見せて|とは|ですか|ますか|でしょうか|[?？]\s*$|どう(?:すれば|した|やっ|思)|なぜ|ありがと|summar|explain/i;

/** 「画像」で頼まれたこと。draw（作る、直す）、summarize（条件をまとめる）、answer（文章で答える）、unsure（言葉だけではわからない）。 */
export function imageIntent(content) {
  if (SUMMARIZE.test(content)) return "summarize";
  if (NO_IMAGE.test(content)) return SUMMARY_WORD.test(content) ? "summarize" : "answer";
  return UNSURE.test(content) ? "unsure" : "draw";
}

export const INTENT_PROMPT = `あなたは、画像を作るアプリの振り分け係です。ユーザーの発言を読み、次のどれかを action に書きます。
- draw: 画像を作る、または直す依頼。描く内容、髪型、服、入れない物などの説明だけのものも含む
- summarize: これまでに頼んだ条件やプロンプトを、文章でまとめてほしい
- answer: 質問、相談、感想、お礼など、文章で答えるもの

例
髪を後ろでまとめて → draw
文字は入れないで → draw
商品を説明している女性 → draw
今の条件を書き出して → summarize
どうすれば背景をぼかせますか → answer`;

export const INTENT_SCHEMA = { type: "object", properties: { action: { enum: ["draw", "summarize", "answer"] } }, required: ["action"] };

/** チャットで、画像を頼んでいるか。 */
export const asksForImage = (message) => Boolean(message && !message.imageSize && !message.attachments?.length && REQUEST.test(message.content)
  && !["summarize", "answer"].includes(imageIntent(message.content)));

/** チャットで画像を頼まれたとき。 */
export const IMAGE_GUIDE_PROMPT = "このアプリでは、画面左上の「画像」に切り替えると、画像を作れます。このチャットでは作れないので、画像を頼まれたら、ほかの話はせず、この方法を1〜2文で案内してください。";

/** 作った画像が残っている会話で、文章で答えるとき。 */
export const IMAGE_ANSWER_PROMPT = "今は画像を作らず、文章で答えてください。画像は、画面左上の「画像」で頼むと、アプリが作ります。あなたには画像そのものは見えないので、出来ばえを見たようには話さず、下の記録をもとに答えてください。プロンプトや条件をまとめるよう頼まれたら、頼まれた内容を最初から最後まで合わせ、後から変えたものは新しいほうだけを使って、1つの説明に書き直してください。";
