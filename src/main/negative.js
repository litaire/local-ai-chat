// 「入れたくないもの」（ネガティブプロンプト）。画面と、画像を作る処理の両方で使う。
export const MAX_NEGATIVE = 2000;

/** 「、」やカンマ、改行で区切られた項目に分ける。 */
export const splitItems = (text) => String(text ?? "").split(/[,、，\n]+/).map((item) => item.trim()).filter(Boolean);

const keyOf = (item) => item.normalize("NFKC").toLowerCase().replace(/[_\s]+/g, " ");

/** text にあって、base にない項目。 */
export function extraItems(text, base) {
  const known = new Set(splitItems(base).map(keyOf));
  return splitItems(text).filter((item) => !known.has(keyOf(item)));
}

/** 別のモデルで使う内容にする。元のモデルの標準（standard）に加えた分だけを、使うモデルの内容（target）に足す。 */
export function moveNegative(text, standard, target) {
  const extra = extraItems(extraItems(text, standard).join("\n"), target);
  return extra.length ? [target.trim().replace(/[,、，]$/, ""), ...extra].filter(Boolean).join(", ") : target;
}
