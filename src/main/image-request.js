const REQUEST = /(?:画像|イラスト|絵|写真|ロゴ|壁紙|アイコン|ポスター)[^。\n]{0,10}(?:生成|作成|作って|作り|つくって|描いて|描き|かいて|ほしい|欲しい)|(?:draw|generate|create|make)\b.{0,20}\b(?:image|picture|illustration|photo|logo)/i;

/** 「画像を作る」がオフのまま、画像を頼んでいるか。 */
export const asksForImage = (message) => Boolean(message && !message.imageSize && !message.attachments?.length && REQUEST.test(message.content));

export const IMAGE_GUIDE_PROMPT = "このアプリでは、回答の下の「この内容で画像を作る」を押すか、画面上部の「画像を作る」をオンにすると、画像を作れます。あなた自身は画像を作れないので、画像を頼まれたら、ほかの話はせず、この方法を1〜2文で案内してください。";
