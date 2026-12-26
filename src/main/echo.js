// AIへの指示や、アプリが付けた記録を、AIがそのまま書き写したときに見分ける。
const ECHO_LENGTH = 16;

/** text に、source と同じ文章が続けて含まれているか。 */
export function echoes(text, source) {
  const clean = (value) => value.replace(/\s+/g, "");
  const target = clean(text);
  const original = clean(source);
  for (let i = 0; i + ECHO_LENGTH <= target.length; i++) if (original.includes(target.slice(i, i + ECHO_LENGTH))) return true;
  return false;
}

/** 0.15.0までは、作った画像の記録をAIの発言として渡していたため、AIがまねをして書くことがあった。書き写した部分を除く。 */
export const stripRecord = (text) => text.replace(/[（(]画像を作成しました(?:。\s*指示\s*[:：][\s\S]*?)?(?:[）)]\s*(?:\n|$)|$)/g, "").trim();
