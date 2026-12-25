const MAX_PAST_RESULT = 1500;

/** 過去のファイル操作を履歴に戻す。長い結果はコンテキストを圧迫するため短くする。 */
function toFunctionCall({ name, params, result }) {
  const json = JSON.stringify(result ?? null);
  return { type: "functionCall", name, params, result: json.length > MAX_PAST_RESULT ? `${json.slice(0, MAX_PAST_RESULT)}…（以下省略）` : result };
}

const imageMade = ({ prompt }) => (prompt ? `（画像を作成しました。指示: ${prompt}）` : "（画像を作成しました）");

/** 保存形式のメッセージ配列を node-llama-cpp の会話履歴と、今回の入力に変換する。 */
export function toPrompt(messages, systemPrompt, { namesOnly = false } = {}) {
  const last = messages.at(-1);
  if (!last || last.role !== "user") throw new Error("最後のメッセージはユーザーの入力である必要があります");
  const history = [];
  if (systemPrompt?.trim()) history.push({ type: "system", text: systemPrompt.trim() });
  for (const m of messages.slice(0, -1)) {
    if (m.role === "user") history.push({ type: "user", text: withAttachments(m, namesOnly) });
    else if (m.image) {
      if (history.at(-1)?.type !== "model") history.push({ type: "model", response: [imageMade(m.image)] }); // 同じ指示で何枚も作ったときは1つにまとめる
    } else if (m.content || m.tools?.length) history.push({ type: "model", response: [...(m.tools ?? []).map(toFunctionCall), ...(m.content ? [m.content] : [])] });
  }
  return { history, prompt: withAttachments(last, namesOnly) };
}

/** 会話に添付されたすべてのファイル。同じ名前なら、後から添付したものを使う。 */
export function attachedFiles(messages) {
  const files = messages.flatMap((m) => (m.role === "user" && m.attachments) || []);
  return [...new Map(files.map(({ name, text }) => [name, { name, text }])).values()];
}

/** namesOnly なら、長い添付は名前だけを入れ、中身はツールで読ませる。 */
export function withAttachments(message, namesOnly = false) {
  const files = message.attachments ?? [];
  if (!files.length) return message.content;
  if (namesOnly) return `${files.map((f) => `【添付ファイル: ${f.name}（長いため、中身は project_read で読む）】`).join("\n")}\n\n${message.content}`;
  const blocks = files.map((f) => `【添付ファイル: ${f.name}】\n${f.text}\n【添付ファイルここまで】`);
  return `${blocks.join("\n\n")}\n\n${message.content}`;
}
