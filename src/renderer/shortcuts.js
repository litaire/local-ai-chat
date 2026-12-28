// キー操作の一覧。ダイアログやメニューが開いている間と、日本語の変換中は使わない。
export const SHORTCUTS = [
  { keys: "Ctrl+N", action: "new", label: "新しいチャット、または新しい画像" },
  { keys: "Ctrl+F", action: "find", label: "開いている会話の中を検索。ブラウザのページを押した後は、そのページの中を検索" },
  { keys: "Ctrl+Shift+F", action: "search", label: "左の「履歴を検索」に移動" },
  { keys: "Esc", action: "stop", label: "発言の編集か、会話の中の検索をやめる。閉じていれば、回答や画像の生成と、読み上げを停止" },
  { keys: "Ctrl+1", action: "chat", label: "「チャット」に切り替え" },
  { keys: "Ctrl+2", action: "image", label: "「画像」に切り替え" },
  { keys: "Ctrl+B", action: "sidebar", label: "左の一覧をたたむ、出す" },
  { keys: "Ctrl+L", action: "input", label: "入力欄に移動" },
  { keys: "Ctrl+M", action: "talk", label: "声での会話を始める、終える" },
  { keys: "Ctrl+End", action: "bottom", label: "会話の一番下へ（入力欄が空のとき）" },
  { keys: "Ctrl+,", action: "settings", label: "設定を開く" },
  { keys: "Ctrl+/", action: "help", label: "この一覧を開く" },
];

/** 押されたキーに合う操作の名前。なければ null。 */
export function shortcutFor({ key, ctrlKey, shiftKey, altKey, metaKey, isComposing, keyCode, repeat }) {
  if (isComposing || keyCode === 229 || repeat || altKey || metaKey) return null;
  const name = key === "Escape" ? "Esc" : key.length === 1 ? key.toUpperCase() : key;
  return SHORTCUTS.find(({ keys }) => keys === `${ctrlKey ? "Ctrl+" : ""}${shiftKey ? "Shift+" : ""}${name}`)?.action ?? null;
}
