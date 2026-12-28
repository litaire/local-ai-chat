/** 記入欄として用意しておく項目。1つずつだけ覚える。 */
export const MEMORY_FIELDS = { call: "呼び方", style: "答え方", likes: "好きなもの", pc: "PC環境" };
const ID = /^[a-zA-Z0-9-]{1,64}$/;
const MAX_ITEM = 300;
const MAX_TOTAL = 4000; // 毎回すべてAIに渡すため、会話に使える長さを圧迫しない量に抑える

/** 覚える、忘れる、今後の決まりごとに関する言葉。ツールを渡すと考える時間が増えるため、必要そうなときだけ渡す。 */
const REQUEST = /覚え|おぼえ|憶え|記憶|忘れ|わすれ|メモリ|今後|これから|次から|今度から|次回から|毎回|いつも|remember|forget|memor|from now on/i;

/** 本人の最新の発言だけで判断する。添付ファイルやWebページの文章では、覚える操作は使えるようにならない。 */
export const mentionsMemory = (messages) => REQUEST.test(messages.at(-1)?.content ?? "");

const KEPT = "(?:(?:今まで|これまで|いままで)(?:に|の|で)?)?(?:(?:私|わたし|僕|ぼく|俺|自分)(?:の|について|に関する|のことで)?)?(?:(?:覚え|おぼえ|記憶し)(?:た|てる|ている|てた|ていた|てくれた)(?:こと|内容|もの|の)|記憶|メモリ)";
const ALL = "(?:全部|ぜんぶ|すべて|全て|みんな|一つ残らず)";
const PLEASE = "(?:て|で)?(?:ください|下さい|くれ|ほしい|欲しい|もらえる|くれる|ね|よ)?";
const FORGET_ALL = [
  `(?:${KEPT}(?:は|を|も)?)?${ALL}(?:を)?(?:忘れ|わすれ)${PLEASE}`, // 全部忘れて
  `${ALL}の?${KEPT}(?:は|を)?(?:忘れ|わすれ|消し|削除し|リセットし)${PLEASE}`,
  `${KEPT}(?:は|を|も)?${ALL}(?:を)?(?:消し|削除し|リセットし)${PLEASE}`,
].map((pattern) => new RegExp(`^${pattern}$`));

/** 覚えたことをすべて忘れるよう頼まれたか。1件ずつしか消せないモデルや、返事だけするモデルがあるため、アプリが行う。「さっきの話は全部忘れて」のような、会話についての頼みは含めない。 */
export const forgetsEverything = (content) => {
  const text = String(content ?? "").replace(/[\s、。，．!！?？]/g, "");
  return FORGET_ALL.some((pattern) => pattern.test(text));
};

export function cleanMemory(text) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("覚える内容がありません");
  if (clean.length > MAX_ITEM) throw new Error(`1件は${MAX_ITEM}文字までです。短くまとめてください`);
  return clean;
}

export function checkMemorySize(items) {
  if (items.reduce((sum, { text }) => sum + text.length, 0) > MAX_TOTAL) throw new Error(`覚えられるのは合計${MAX_TOTAL.toLocaleString("ja-JP")}文字までです。不要なものを消してください`);
}

/** 使う範囲。どちらもなければ、すべてのチャット。 */
export function cleanScope({ projectId, characterId } = {}) {
  if ([projectId, characterId].some((id) => id && !ID.test(id))) throw new Error("覚える範囲が正しくありません");
  return characterId ? { characterId } : projectId ? { projectId } : {};
}

export const sameScope = (a, b) => (a.projectId ?? null) === (b.projectId ?? null) && (a.characterId ?? null) === (b.characterId ?? null);

/** 今の会話で使うもの。 */
export const usableMemories = (items, { projectId, characterId }) => items.filter((item) => (item.characterId ? item.characterId === characterId : !item.projectId || item.projectId === projectId));

const labeled = ({ field, text }) => (MEMORY_FIELDS[field] ? `${MEMORY_FIELDS[field]}: ${text}` : text);

/** AIに渡す1行。characterName は、今話しているキャラクターの名前。 */
export const memoryLine = (item, characterName) => `${item.characterId ? `「${characterName}」と話すとき: ` : ""}${item.field ? "ユーザーの" : ""}${labeled(item)}`;

/** 「このキャラクターでは」「このプロジェクトでは」と頼まれたら、その範囲で覚える。 */
export const requestedScope = (content, { projectId, characterId }) => cleanScope({
  characterId: /このキャラ/.test(content) ? characterId : null, projectId: /このプロジェクト/.test(content) ? projectId : null,
});

export const memoryPrompt = (texts) => `ユーザーが以前の会話で伝えた、好みや決まりごとです。
${texts.map((text, i) => `${i + 1}. ${text}`).join("\n")}
- 答え方の好みや決まりごとは、どの会話でも最初から守る
- 今の会話でのユーザーの言葉や、プロジェクトの指示、キャラクターの設定と食い違うときは、そちらを優先する。「〜と話すとき」と付いたものは、キャラクターの設定より優先する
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

/* ---------- 覚える内容の案と、覚えるかの提案 ---------- */
const SECRET = /パスワード|パスコード|暗証|カード番号|口座番号|マイナンバー|apiキー|password|passcode|api[ _-]?key|\d{12,}/i;
/** 好みや決まりごと、本人のことを書いていそうな言葉。毎回モデルに確かめると重いため、これがあるときだけ確かめる。 */
const HINT = /好き|好み|嫌い|苦手|派(?:です|だ|なので)|呼んで|呼ばれ|敬語|タメ口|ため口|口調|箇条書き|短く|簡潔|詳しく|丁寧に|結論から|専門用語|絵文字|(?:円|表|日本語|英語|西暦)で|使って(?:い|る|ま)|住んで|働いて|勤めて|飼って|持って(?:い|る|ま)|(?:私|わたし|あたし|僕|ぼく|俺|おれ|自分)(?:は|の|が|も)|\b(?:i am|i'm|i use|i like|i prefer|my)\b/i;

/** 返答の後に、覚えるかどうかを提案してよい発言か。すでに覚える操作をした返答（reply）には出さない。 */
export const mayHoldMemory = (content, reply) => (HINT.test(content) || REQUEST.test(content)) && !SECRET.test(content)
  && !reply?.tools?.some(({ name }) => name.startsWith("memory_"));

export const MEMORY_DRAFT_PROMPT = `あなたは、ユーザーのことを覚えておく係です。ユーザーの発言から、別の会話でも役に立つ内容を1つ選び、text に短い1文で書きます。
- 後でその文だけを読んでも意味がわかるように書く。「それ」「さっきの」は使わない
- 頼みごとは「回答は〜する」のような決まりに、本人のことは「〜が好き」「〜を使っている」のような事実に直す
- 今回の質問や、今だけの予定は書かない。長く変わらない部分だけを書く
- 発言に書かれていないことを足さない。発言に答えない
- 主語の「私は」「ユーザーは」は付けない。ユーザーと同じ言語で書く

例
もっと短く、箇条書きで答えて → 回答は短く、箇条書きにする
私はRX 9070 XTを使ってるんだけど、このゲームは動く？ → グラフィックボードはRX 9070 XT
大阪に住んでるけど、近くの温泉は？ → 大阪に住んでいる
私のことはユキと呼んで → 「ユキ」と呼ぶ`;
export const MEMORY_DRAFT_SCHEMA = { type: "object", properties: { text: { type: "string", maxLength: 150 } }, required: ["text"] };

export const MEMORY_SUGGEST_PROMPT = `あなたは、ユーザーのことを覚えておくかどうかを決める係です。ユーザーの発言に、これから先の別の会話でもずっと役に立つ内容があるかを kind で答えます。
- preference: 答え方の好みや、これからも続ける決まりごと
- fact: 本人についての、長く変わらない事実（呼び方、好き嫌い、仕事、持ち物、PCなど）
- none: それ以外。1つの質問や作業だけに付けた条件、今回だけの頼みごと、質問、感想、今日の予定や気分、物語やセリフの中の話、ほかの人の話、「覚えていること」にすでにある内容
- 迷ったら none にする

none でなければ、text に覚える内容を短い1文で書きます。none なら空にします。
- 後でその文だけを読んでも意味がわかるように書く。主語の「私は」「ユーザーは」は付けない
- 発言に書かれていないことを足さない。発言に答えない。ユーザーと同じ言語で書く

例
もっと短く、箇条書きで答えて → preference「回答は短く、箇条書きにする」
私はRX 9070 XTを使ってるんだけど、このゲームは動く？ → fact「グラフィックボードはRX 9070 XT」
大阪に住んでるけど、近くの温泉は？ → fact「大阪に住んでいる」
私のことはユキと呼んで → preference「「ユキ」と呼ぶ」
この文章を英語で短く書き直して → none
2つの製品の違いを表にして → none
私は今日ちょっと疲れた → none
主人公が「僕は猫が好き」と言う場面を書いて → none`;
export const MEMORY_SUGGEST_SCHEMA = { type: "object", properties: { kind: { enum: ["preference", "fact", "none"] }, text: { type: "string", maxLength: 150 } }, required: ["kind", "text"] };

const MAX_QUESTION = 1500;
export const memoryQuestion = (content, known = []) => [
  known.length && `【覚えていること】\n${known.map((text) => `- ${text}`).join("\n")}`, `【ユーザーの発言】\n${content.slice(0, MAX_QUESTION)}`,
].filter(Boolean).join("\n\n");

const compact = (text) => text.replace(/[\s、。，．,.!！]/g, "").toLowerCase();
/** モデルの答えを、画面に出す案にする。使えないものと、覚えていること（known）と同じものは空にする。 */
export function cleanMemoryDraft(answer, known = []) {
  if (!answer || answer.kind === "none") return "";
  const text = String(answer.text ?? "").replace(/\s+/g, " ").trim().replace(/^[「『"]([^「」『』"]*)[」』"]$/, "$1").replace(/^(?:ユーザー|私|僕|俺)は、?/, "").replace(/。$/, "");
  return text.length < 2 || text.length > MAX_ITEM || SECRET.test(text) || known.some((other) => compact(other).includes(compact(text))) ? "" : text;
}

/** AIが覚えた内容を変える処理。items は回答を始めた時点の一覧で、途中で消しても番号はずれない。 */
export async function runMemoryTool(store, items, name, params, { scope, onSaved } = {}) {
  try {
    if (name === "memory_save") {
      const { item, added } = await store.addMemory({ text: params?.text, ...scope });
      if (added) onSaved?.({ id: item.id, text: item.text });
      return { saved: item.text };
    }
    if (name === "memory_delete") {
      const item = items[Math.trunc(Number(params?.number)) - 1];
      if (!item) return { error: "その番号のものはありません" };
      await store.deleteMemory(item.id);
      return { deleted: labeled(item) };
    }
    return { error: "存在しない操作です" };
  } catch (error) {
    return { error: error.message };
  }
}
