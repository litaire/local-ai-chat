const MAX_ITEM = 300;
const MAX_TOTAL = 4000; // 毎回すべてAIに渡すため、会話に使える長さを圧迫しない量に抑える

/** 覚える、忘れる、今後の決まりごとに関する言葉。ツールを渡すと考える時間が増えるため、必要そうなときだけ渡す。 */
const REQUEST = /覚え|おぼえ|憶え|記憶|忘れ|わすれ|メモリ|今後|これから|次から|今度から|次回から|毎回|いつも|remember|forget|memor|from now on/i;

/** 本人の最新の発言だけで判断する。添付ファイルやWebページの文章では、覚える操作は使えるようにならない。 */
export const mentionsMemory = (messages) => REQUEST.test(messages.at(-1)?.content ?? "");

export function cleanMemory(text) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("覚える内容がありません");
  if (clean.length > MAX_ITEM) throw new Error(`1件は${MAX_ITEM}文字までです。短くまとめてください`);
  return clean;
}

export function checkMemorySize(items) {
  if (items.reduce((sum, { text }) => sum + text.length, 0) > MAX_TOTAL) throw new Error(`覚えられるのは合計${MAX_TOTAL.toLocaleString("ja-JP")}文字までです。不要なものを消してください`);
}

export const memoryPrompt = (texts) => `ユーザーが以前の会話で伝えた、好みや決まりごとです。
${texts.map((text, i) => `${i + 1}. ${text}`).join("\n")}
- 答え方の好みや決まりごとは、どの会話でも最初から守る
- 今の会話でのユーザーの言葉や、プロジェクトの指示と食い違うときは、そちらを優先する
- 質問に関係のない内容を、わざわざ持ち出さない`;

export const MEMORY_EDIT_PROMPT = `あなたは、ユーザーの好みや決まりごとを、すべての会話で使えるように覚えておけます。
- 「覚えておいて」「今後は〜して」のように、これから先も使うことを伝えられたら、すぐに memory_save を呼び出す。1件ずつ、後で読んでもわかる短い文にする
- 「忘れて」と頼まれたら、上の一覧の番号を指定して memory_delete を呼び出す
- 内容が変わったときは、古いものを memory_delete で消してから、新しいものを memory_save で覚える
- 操作が終わったら、何を覚えたか、忘れたかを必ず一言で伝える
- ツールを呼び出さずに「覚えました」「忘れました」と言わない。失敗したら、そのまま伝える
- この会話だけの頼みごとや、覚え方についての質問では使わない。一覧にあるものは覚え直さない
- パスワードや暗証番号は覚えない`;

export const MEMORY_OFF_PROMPT = "ほかの会話のために内容を覚えておく機能は、今はオフです。覚えておくよう頼まれたら、覚えたとは言わず、画面左下の「覚えたこと」でオンにできると伝えてください。";

/** AIが覚えた内容を変える処理。items は回答を始めた時点の一覧で、途中で消しても番号はずれない。 */
export async function runMemoryTool(store, items, name, params) {
  try {
    if (name === "memory_save") return { saved: (await store.addMemory(params?.text)).text };
    if (name === "memory_delete") {
      const item = items[Math.trunc(Number(params?.number)) - 1];
      if (!item) return { error: "その番号のものはありません" };
      await store.deleteMemory(item.id);
      return { deleted: item.text };
    }
    return { error: "存在しない操作です" };
  } catch (error) {
    return { error: error.message };
  }
}
