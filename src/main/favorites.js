import { MAX_NEGATIVE } from "./negative.js";

const MAX_ITEMS = 200;
const LIMITS = { name: 60, text: 4000 };

/** よく使う画像の指示。名前を省いたら、指示の初めの部分を使う。negative は「入れたくないもの」で、modelId は、それを使っていた画像モデル。 */
export function cleanFavorite(value) {
  const text = String(value?.text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) throw new Error("お気に入りに入れる指示がありません");
  if (text.length > LIMITS.text) throw new Error(`指示は${LIMITS.text.toLocaleString("ja-JP")}文字までです`);
  const name = String(value.name ?? "").replace(/\s+/g, " ").trim() || text.replace(/\s+/g, " ").slice(0, 30);
  if (name.length > LIMITS.name) throw new Error(`名前は${LIMITS.name}文字までです`);
  const negative = String(value.negative ?? "").trim();
  if (negative.length > MAX_NEGATIVE) throw new Error(`「入れたくないもの」は${MAX_NEGATIVE.toLocaleString("ja-JP")}文字までです`);
  return { name, text, ...(value.negative != null && value.modelId && { negative, modelId: String(value.modelId) }) };
}

export function checkFavoriteCount(items) {
  if (items.length > MAX_ITEMS) throw new Error(`お気に入りは${MAX_ITEMS}件までです。不要なものを消してください`);
}
