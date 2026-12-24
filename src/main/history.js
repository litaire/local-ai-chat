/** 保存形式のメッセージ配列を node-llama-cpp の会話履歴と、今回の入力に変換する。 */
export function toPrompt(messages, systemPrompt) {
  const last = messages.at(-1);
  if (!last || last.role !== "user") throw new Error("最後のメッセージはユーザーの入力である必要があります");
  const history = [];
  if (systemPrompt?.trim()) history.push({ type: "system", text: systemPrompt.trim() });
  for (const m of messages.slice(0, -1)) {
    if (m.role === "user") history.push({ type: "user", text: withAttachments(m) });
    else if (m.content) history.push({ type: "model", response: [m.content] });
  }
  return { history, prompt: withAttachments(last) };
}

export function withAttachments(message) {
  const files = message.attachments ?? [];
  if (!files.length) return message.content;
  const blocks = files.map((f) => `【添付ファイル: ${f.name}】\n${f.text}\n【添付ファイルここまで】`);
  return `${blocks.join("\n\n")}\n\n${message.content}`;
}
