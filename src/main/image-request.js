const REQUEST = /(?:画像|イラスト|絵|写真|ロゴ|壁紙|アイコン|ポスター)[^。\n]{0,10}(?:生成|作成|作って|作り|つくって|描いて|描き|かいて|ほしい|欲しい)|(?:draw|generate|create|make)\b.{0,20}\b(?:image|picture|illustration|photo|logo)/i;

/** 「画像を作る」がオフのまま、画像を頼んでいるか。 */
export const asksForImage = (message) => Boolean(message && !message.imageSize && !message.attachments?.length && REQUEST.test(message.content));

/** 画像のモデルがまだないとき。 */
export const IMAGE_GUIDE_PROMPT = "このアプリでは、画面左下の「モデル」の「画像」タブから画像用のモデルをダウンロードすると、会話の中で画像を作れます。まだダウンロードされていないので、画像を頼まれたら、ほかの話はせず、この方法を1〜2文で案内してください。";

/** 画像のモデルがあり、画像の話題に文章で答えるとき。 */
export const IMAGE_ANSWER_PROMPT = "画像は、ユーザーが頼めば、このアプリの別の機能が作ります。「画像を作れない」とは言わないでください。会話の中の「画像を作成しました」は、その機能が作った画像の記録です。あなたには画像そのものは見えないので、出来ばえを見たようには話さず、指示の内容をもとに答えてください。";

const TOPIC = /画像|イラスト|絵|写真|描|ロゴ|壁紙|アイコン|ポスター|\b(?:draw|paint|image|picture|illustration|photo|logo)/i;

/** 画像の依頼かもしれない発言か。質問も含むので、実際に作るかどうかは会話用のモデルが決める。 */
export const canMakeImage = (message) => Boolean(message && !message.attachments?.length && TOPIC.test(message.content));
