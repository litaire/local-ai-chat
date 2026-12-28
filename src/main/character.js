// キャラクター（性格、口調、返答の仕方）の内容と、AIへの指示。

/** 登録できる文章の項目と、文字数の上限。毎回すべてAIに渡すため、会話に使える長さを圧迫しない量に抑える。 */
export const CHARACTER_LIMITS = { name: 40, personality: 2000, speech: 1000, style: 1000, appearance: 500, examples: 2000, greeting: 500 };
export const CHARACTER_LABELS = { name: "名前", personality: "性格と設定", speech: "口調", style: "返答の仕方", appearance: "見た目", examples: "会話例", greeting: "最初のあいさつ" };
const ICON = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_ICON = 300_000;
export const VOICE_PATTERN = /^[0-9a-f-]{36}\.gguf$/;
export const SAMPLE_PATTERN = /^[0-9a-f-]{36}\.wav$/;
export const VOICE_LIMITS = { caption: 300, manner: 200 };
/** 声の素材の長さ（秒）。min は1つの素材と合計の両方、max は合計と1回の録音の上限。声のモデルは、120秒より後を使わない。 */
export const SAMPLE_SECONDS = { min: 5, max: 120 };
const MAX_SAMPLES = 100;
const MAX_PAST_VOICES = 3;

/** 声の登録。file は声のファイル、caption は声を作った説明（素材から作ったなら空）、manner は話し方。素材から作った声には、使った数（count）と長さ（seconds）も付く。madeAt は、作った時刻。 */
function cleanVoice(voice) {
  if (!voice) return null;
  if (!VOICE_PATTERN.test(voice.file)) throw new Error("声のファイルの名前が正しくありません");
  const text = (key) => String(voice[key] ?? "").replace(/\s+/g, " ").trim().slice(0, VOICE_LIMITS[key]);
  const numbers = Object.fromEntries(["madeAt", "count", "seconds"].filter((key) => Number.isFinite(voice[key])).map((key) => [key, voice[key]]));
  return { file: voice.file, caption: text("caption"), manner: text("manner"), ...numbers };
}

/** 声の素材。file は元の音、clean はBGMを取り除いた音 { file, from, to } で、useClean ならそちらを使う。from と to は使う範囲（秒）。use が false なら、声を作るときに使わない。 */
function cleanSample({ file, name, seconds, from, to, use, clean, useClean }) {
  if (![file, ...(clean ? [clean.file] : [])].every((item) => SAMPLE_PATTERN.test(item))) throw new Error("声の素材のファイルの名前が正しくありません");
  const isRange = (range) => range.from >= 0 && range.from < range.to && range.to <= seconds;
  if (!isRange({ from, to }) || (clean && !isRange(clean))) throw new Error("声の素材の範囲が正しくありません");
  return {
    file, name: String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 100), seconds, from, to, use: Boolean(use),
    clean: clean ? { file: clean.file, from: clean.from, to: clean.to } : null, useClean: Boolean(clean && useClean),
  };
}

/** 声を替える。それまでの声は、後で戻せるように pastVoices に残す。 */
export function changeVoice({ voice, pastVoices = [] }, next) {
  const past = [voice, ...pastVoices].filter((item, i, all) => item && item.file !== next?.file && all.findIndex((other) => other?.file === item.file) === i);
  return { voice: next, pastVoices: past.slice(0, MAX_PAST_VOICES) };
}

/** 画面から届いた内容を、保存できる形にする。知らない項目は除く。 */
export function cleanCharacter(value) {
  const character = {};
  for (const [key, limit] of Object.entries(CHARACTER_LIMITS)) {
    const text = String(value?.[key] ?? "").replace(/\r\n?/g, "\n").trim();
    if (text.length > limit) throw new Error(`「${CHARACTER_LABELS[key]}」は${limit.toLocaleString("ja-JP")}文字までです`);
    character[key] = key === "name" ? text.replace(/\s+/g, " ") : text;
  }
  if (!character.name) throw new Error("名前を入力してください");
  const samples = value.samples ?? [];
  if (samples.length > MAX_SAMPLES) throw new Error(`声の素材は、1人に${MAX_SAMPLES}個までです`);
  if (value.icon && (value.icon.length > MAX_ICON || !ICON.test(value.icon))) throw new Error("この画像はアイコンに使えません");
  return { ...character, icon: value.icon || null, modelFile: value.modelFile ? String(value.modelFile) : null, ...changeVoice({ pastVoices: (value.pastVoices ?? []).map(cleanVoice) }, cleanVoice(value.voice)), samples: samples.map(cleanSample) };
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

/**
 * 会話例を、実際のやりとりの形（会話履歴）にする。指示の文章だけでは口調が出にくいモデルに、指示と合わせて渡す。
 * 本当の会話と取り違えて「さっき話した」と答えないよう、前後に例文だと書く。
 * 「相手：…」「名前：…」の2人のやりとりとして読めなければ、空を返す。
 */
export function exampleTurns({ name, examples }) {
  const labelOf = (line) => /^\s*([^:：]{1,40}?)\s*[:：]\s*(.*)$/.exec(line);
  const lines = examples.split("\n");
  const partner = labelOf(lines.find((line) => line.trim()) ?? "")?.[1];
  if (!partner || partner === name) return [];
  const turns = [];
  for (const line of lines) {
    const [, label, rest] = labelOf(line) ?? [];
    const type = label === name ? "model" : label === partner ? "user" : null;
    if (type && turns.at(-1)?.type !== type) turns.push({ type, text: rest });
    else turns.at(-1).text += `\n${type ? rest : line}`;
  }
  if (turns.at(-1).type === "user") turns.pop(); // 返事のない発言は使わない
  const cleaned = turns.map(({ type, text }) => ({ type, text: text.trim() }));
  if (cleaned.some(({ text }) => !text)) return [];
  return [
    { type: "system", text: "次のやりとりは、口調の手本として作った例文です。実際の会話ではありません。" },
    ...cleaned.map(({ type, text }) => (type === "user" ? { type, text } : { type, response: [text] })),
    { type: "system", text: "例文はここまでです。実際の会話は、この後から始まります。これまでの話を聞かれたら、この後の会話だけをもとに答え、まだ何も話していなければ、そう伝えてください。例文の内容には触れません。" },
  ];
}

const LOOKS_BACK = /さっき|先ほど|先程|さきほど|ここまで|これまで|今まで|いままで|この会話|前に|前の|前回|最初に|はじめに|もう一度|覚えて|おぼえて|思い出|話した|話して(?:い)?た|言った|言って(?:い)?た|聞いた|したっけ|だっけ|まとめて|要約|振り返/;

/** これまでの話にふれているか。例文だと書いても、本当に話したことと取り違えるので、このときは会話例をやりとりの形では渡さない。 */
export const looksBack = (content) => LOOKS_BACK.test(content);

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
