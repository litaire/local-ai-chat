const MAX_PAST_RESULT = 1500;

/** 過去のファイル操作を履歴に戻す。長い結果はコンテキストを圧迫するため短くする。 */
function toFunctionCall({ name, params, result }) {
  const json = JSON.stringify(result ?? null);
  return { type: "functionCall", name, params, result: json.length > MAX_PAST_RESULT ? `${json.slice(0, MAX_PAST_RESULT)}…（以下省略）` : result };
}

const IMAGE_MADE = "（画像を作成しました）";

/** 保存形式のメッセージ配列を node-llama-cpp の会話履歴と、今回の入力に変換する。 */
export function toPrompt(messages, systemPrompt) {
  const last = messages.at(-1);
  if (!last || last.role !== "user") throw new Error("最後のメッセージはユーザーの入力である必要があります");
  const history = [];
  if (systemPrompt?.trim()) history.push({ type: "system", text: systemPrompt.trim() });
  for (const m of messages.slice(0, -1)) {
    if (m.role === "user") history.push({ type: "user", text: withAttachments(m) });
    else if (m.image) {
      if (history.at(-1)?.type !== "model") history.push({ type: "model", response: [IMAGE_MADE] }); // 同じ指示で何枚も作ったときは1つにまとめる
    } else if (m.content || m.tools?.length) history.push({ type: "model", response: [...(m.tools ?? []).map(toFunctionCall), ...(m.content ? [m.content] : [])] });
  }
  return { history, prompt: withAttachments(last) };
}

export function withAttachments(message) {
  const files = message.attachments ?? [];
  if (!files.length) return message.content;
  const blocks = files.map((f) => `【添付ファイル: ${f.name}】\n${f.text}\n【添付ファイルここまで】`);
  return `${blocks.join("\n\n")}\n\n${message.content}`;
}
