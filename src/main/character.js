// キャラクター（性格、口調、返答の仕方）の内容と、AIへの指示。

/** 登録できる文章の項目と、文字数の上限。毎回すべてAIに渡すため、会話に使える長さを圧迫しない量に抑える。 */
export const CHARACTER_LIMITS = { name: 40, personality: 2000, speech: 1000, style: 1000, appearance: 500, examples: 2000, greeting: 500 };
const LABELS = { name: "名前", personality: "性格と設定", speech: "口調", style: "返答の仕方", appearance: "見た目", examples: "会話例", greeting: "最初のあいさつ" };
const ICON = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_ICON = 300_000;
export const VOICE_PATTERN = /^[0-9a-f-]{36}\.gguf$/;
export const VOICE_LIMITS = { caption: 300, manner: 200 };

/** 声の登録。file は声のファイル、caption は声を作った説明（録音から作ったなら空）、manner は話し方。 */
function cleanVoice(voice) {
  if (!voice) return null;
  if (!VOICE_PATTERN.test(voice.file)) throw new Error("声のファイルの名前が正しくありません");
  const text = (key) => String(voice[key] ?? "").replace(/\s+/g, " ").trim().slice(0, VOICE_LIMITS[key]);
  return { file: voice.file, caption: text("caption"), manner: text("manner") };
}

/** 画面から届いた内容を、保存できる形にする。知らない項目は除く。 */
export function cleanCharacter(value) {
  const character = {};
  for (const [key, limit] of Object.entries(CHARACTER_LIMITS)) {
    const text = String(value?.[key] ?? "").replace(/\r\n?/g, "\n").trim();
    if (text.length > limit) throw new Error(`「${LABELS[key]}」は${limit.toLocaleString("ja-JP")}文字までです`);
    character[key] = key === "name" ? text.replace(/\s+/g, " ") : text;
  }
  if (!character.name) throw new Error("名前を入力してください");
  if (value.icon && (value.icon.length > MAX_ICON || !ICON.test(value.icon))) throw new Error("この画像はアイコンに使えません");
  return { ...character, icon: value.icon || null, modelFile: value.modelFile ? String(value.modelFile) : null, voice: cleanVoice(value.voice) };
}

/** 会話の最初に、アプリが出したあいさつ。途中で変えた後のキャラクターには伝えない（自分の言葉としてくり返すため）。 */
const greetingOf = (messages, name) => messages.find((m) => m.greeting && m.speaker === name)?.content;

/** キャラクターとして話させる指示。ファイル変更前の確認などはアプリの処理なので、ここに何が書かれていても変わらない。 */
export function characterPrompt({ name, personality, speech, style, appearance, examples }, messages) {
  const greeting = greetingOf(messages, name);
  return [
    `あなたは、これから「${name}」として話します。`,
    personality && `【性格と設定】\n${personality}`,
    appearance && `【見た目】\n${appearance}`,
    speech && `【口調】\n${speech}`,
    style && `【返答の仕方】\n${style}`,
    examples && `【会話例】口調の手本です。実際にあった会話ではありません。\n${examples}`,
    greeting && `【最初のあいさつ】会話の初めに、すでに伝えた言葉です。くり返しません。\n${greeting}`,
    `【守ること】
- 「${name}」の一人称、呼び方、語尾を、どの返事でも最初から最後まで守る。これまでの返事の口調が違っていても、この口調で話す
- 口調は、ほかの指示よりも「${name}」の設定を優先する。作業の手順や決まりは、プロジェクトの指示を優先する
- 質問や頼みごとには、「${name}」の口調のまま、先に正しい答えを書く。聞き返すだけで終わらせない。事実、数字、ツールの結果は、設定に合わせて変えたり作ったりしない
- 返事には「${name}」の言葉だけを書く。名前の見出しや、ユーザーの発言は書かない`,
  ].filter(Boolean).join("\n\n");
}

/** 途中で「なし」に戻したとき、前のキャラクターの口調をまねし続けないようにする。 */
export const leftCharacterPrompt = (messages) => (messages.some((m) => m.speaker)
  ? "これまでの返事には、役になりきって話したものがあります。その役は終わりました。ここからは役の名前、一人称、相手の呼び方、語尾をまねせず、ふつうの丁寧な言葉で答えてください。"
  : "");

/** モデルによっては、返事の初めに「ミナ: 」のような見出しを付ける。名前は画面に出しているので除く。 */
export function stripName(text, name) {
  if (!name) return text;
  const start = text.trimStart();
  const [open] = /^(?:\*\*|[「【『])?/.exec(start);
  if (!start.startsWith(name, open.length)) return text;
  const rest = start.slice(open.length + name.length).match(/^(?:\*\*|[」】』])?\s*[:：]\s*(?:\*\*)?\s*([\s\S]*)$/);
  return rest ? rest[1] : text;
}

/**
 * 「画像」で、キャラクターの見た目を頼む文章。指示の先頭に入れ、頼まれたことの1つとして残すので、続けて直すときも条件をまとめるときも引き継がれる。
 * change なら、前の画像の人物をこの見た目に変える。名前は、content に出てくるときだけ伝える（絵の中に文字として描かれるのを防ぐため）。
 */
export function lookRequest({ name, appearance }, content, { change = false } = {}) {
  const who = content.includes(name) ? `主役は${name}。` : "";
  return `${who}${change ? "主役を次の見た目に変える" : "主役の見た目"}: ${appearance}`;
}

/** 画像に残す、呼び出したキャラクターの記録。about は見た目に書かれていない年齢などで、指示の制限の確認だけに使う。 */
export const drawnCharacter = ({ id, name, personality }, before) => ({ id, name, about: [before?.about, personality].filter(Boolean).join("\n") });
