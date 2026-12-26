// 元の画像からの「変化の大きさ」（0〜100%、5%刻み）。画面と、画像を作る処理の両方で使う。
export const CHANGE_STEP = 5;
export const DEFAULT_CHANGE = 50;
/** この値では元の画像を使わず、同じ指示で新しく作る。 */
export const NEW_IMAGE = 100;

export const isChange = (value) => Number.isInteger(value) && value >= 0 && value <= NEW_IMAGE && value % CHANGE_STEP === 0;

export function describeChange(change) {
  if (change >= NEW_IMAGE) return "元の画像を使わず、新しく作る";
  if (change === 0) return "ほぼ元のまま";
  if (change <= 30) return "小さい（色や細部）";
  return change <= 65 ? "中くらい（構図は近いまま）" : "大きい（ほぼ別の絵）";
}

/**
 * sd-cli に渡す --steps と --strength。range は、そのモデルで5%と95%にあたる、描き直す工程の割合。間は均等に分ける。
 * sd-cli は全体の steps のうち、最後の floor(steps × strength) + 1 回だけを計算する。8回ほどで描くモデルでは
 * 5%の差が切り捨てられて同じ結果になるため、割合が合うように全体の回数を増やす。
 */
export function changeOptions(change, { steps, changeRange: [low, high] }) {
  const unit = (high - low) / 18; // 5%ぶんの差
  const ratio = change === 0 ? low / 2 : low + unit * (change / CHANGE_STEP - 1);
  let runs = Math.max(2, Math.round(steps * ratio));
  while (Math.abs(runs / Math.round(runs / ratio) - ratio) > unit * 0.45) runs++; // 隣の値と入れ替わらない範囲に収める
  const total = Math.round(runs / ratio);
  return { steps: total, strength: Number(((runs - 0.5) / total).toFixed(4)), runs };
}
