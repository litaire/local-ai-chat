const REQUEST = /(?:画像|イラスト|絵|写真|ロゴ|壁紙|アイコン|ポスター)[^。\n]{0,10}(?:生成|作成|作って|作り|つくって|描いて|描き|かいて|ほしい|欲しい)|(?:draw|generate|create|make)\b.{0,20}\b(?:image|picture|illustration|photo|logo)/i;

/** チャットで、画像を頼んでいるか。 */
export const asksForImage = (message) => Boolean(message && !message.imageSize && !message.attachments?.length && REQUEST.test(message.content));

/** チャットで画像を頼まれたとき。 */
export const IMAGE_GUIDE_PROMPT = "このアプリでは、画面左上の「画像」に切り替えると、画像を作れます。このチャットでは作れないので、画像を頼まれたら、ほかの話はせず、この方法を1〜2文で案内してください。";

/** 作った画像が残っている会話で、文章で答えるとき。 */
export const IMAGE_ANSWER_PROMPT = "このアプリでは、画面左上の「画像」に切り替えると、画像を作れます。会話の中の「画像を作成しました」は、その機能が作った画像の記録です。あなたには画像そのものは見えないので、出来ばえを見たようには話さず、指示の内容をもとに答えてください。";
