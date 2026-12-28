// 会話の中で、キャラクターの声を作る・調整する頼みを見分ける。会話用のモデルに任せると「声はない」と答えて終わることがあるため、アプリが判断する。

const MAX_REQUEST = 80; // これより長い発言は、声の話が出てくるだけのことが多い
const MAX_FOLLOW = 40;

/** 声の登録とは関係のない「声」。 */
const OTHER = /歌声|鳴き声|泣き声|笑い声|叫び声|声優|声明|声援|声(?:を|も)?(?:か|掛)け|[か掛]け声|声に出|声が(?:出|で)|声を(?:出|だ)|(?:ファイル|コード|プログラム|小説|物語|台本|歌詞|セリフ|台詞|文章|メール|画像|絵|イラスト|動画)を?|作り方|やり方|方法|仕組み|とは/;
const REFUSE = /(?:作ら|変え|登録し|付け|つけ|直さ|し)(?:ないで|なくて)|(?:いら|要ら)ない|不要|やめ/;
const CREATE = /声(?:色|質)?.{0,10}?(?:(?:作|つく)(?:っ|り|ろ|れ|成)|登録|生成|(?:付|つ)け(?:て|た[いく]|よう)|決め(?:て|た[いく]|よう)|用意し|設定し|(?:が|も)(?:欲|ほ)し)/;
const ASKING = /(?:て|で|たい|よう|ろう|しい|登録|生成|作成|お願い|できる|れる)$/;

const TRAIT = "(?:低|高|若|幼|大人|落ち着|おちつ|明る|暗|かわい|可愛|優し|やさし|柔らか|やわらか|ハスキー|かすれ|元気|クール|透き通|透明|息|色っぽ|渋|太|細|しっとり|はきはき|ハキハキ|はっきり|お姉さん|少年|少女|男|女|甘|キー|トーン|ささや|凛|上品)";
/** 声色を変える頼みの終わり方。「声が低いね」のような感想は含めない。 */
const CHANGE_END = "(?:(?:し|変え|かえ|直し|なおし|調整し|変更し|(?:作|つく)っ|作り直し|寄せ|近づけ|上げ|あげ|下げ|さげ)て|(?:感じ|め|風|声)(?:で|に|が)|がいい|変えたい|直したい|したい|調整|変更|お願い)$";
const CHANGE = new RegExp(`声(?=.*(?:${TRAIT}|変え|かえ|直し|なおし|調整|変更|別|違う|ほか|他)).*${CHANGE_END}|${TRAIT}.*声.*${CHANGE_END}|声.*${TRAIT}\\S{0,3}(?:く|に|めで)$|(?:別|違う|ほか|他)の?声.*${CHANGE_END}`);
/** 声を作った直後なら、「声」と言わなくても声の話とみなす。 */
const FOLLOW = new RegExp(`${TRAIT}.*${CHANGE_END}|${TRAIT}\\S{0,4}(?:く|に|で)$|^(?:別|違う|ほか|他)の?(?:声|の|感じ)?(?:が|に|で|を|も)?(?:いい|して|お願い|作って|聞かせて|試して)?$|作り直して$`);
const ACCEPT = /^(?:じゃあ|うん|はい)?(?:この|今の|その)?(?:声|これ|それ)(?:で|に|が)(?:いい|OK|ok|お願い(?:します)?|して|決め(?:て|た)|決定|登録して)$/;

const SPEECH = /話|しゃべ|喋|読|声|音量|ボリューム|スピード|速さ|速度|早口|聞こえ/;
const MORE = "(?:もっと|もう少し|もうちょっと|少し|ちょっと|すこし|かなり|ずっと|とても)*";
const SAY = "(?:と)?(?:話し|しゃべっ|喋っ|読ん|読み上げ|聞かせ|言っ|し)?[てで]?";
const tuning = (word) => ({ inside: new RegExp(`(?:${word})(?:に|で|と)?(?:(?:話し|しゃべっ|喋っ|読み上げ|言っ|し)て|読んで|お願い)?$`), alone: new RegExp(`^${MORE}(?:${word})(?:に|で)?${SAY}$`) });
const TUNINGS = [
  { ...tuning("ゆっくり(?:め)?|(?:遅|おそ)(?:く|め)|(?:早口|速|早|はや)すぎ(?:る|て)?|(?:スピード|速さ|速度)を?(?:落とし|下げ)て"), key: "voiceSpeed", sign: -1 },
  { ...tuning("(?:速|早|はや)(?:く|め)|早口|(?:遅|おそ)すぎ(?:る|て)?|(?:スピード|速さ|速度)を?(?:上げ|あげ)て"), key: "voiceSpeed", sign: 1 },
  { ...tuning("(?:小さ|ちいさ)(?:く|め)|静か|(?:大き|おおき)すぎ(?:る|て)?|(?:音量|ボリューム|声)を?(?:下げ|さげ|落とし)て"), key: "voiceVolume", sign: -1 },
  { ...tuning("(?:大き|おおき)(?:く|め)|(?:小さ|ちいさ)すぎ(?:る|て)?|聞こえ(?:ない|にくい|づらい)|(?:音量|ボリューム)を?(?:上げ|あげ)て"), key: "voiceVolume", sign: 1 },
];
const STEPS = { voiceSpeed: { step: 0.1, min: 0.7, max: 1.5 }, voiceVolume: { step: 15, min: 0, max: 100 } };

const POLITE = /(?:ください|下さい|くださる|くれる|くれない|くれ|もらえる|もらえない|もらえますか|くれますか|ほしい(?:です)?|欲しい(?:です)?|みて|します|です|ます|かな|かも|[ねよなの])$/;
/** 記号と、終わりのていねいな言い方を除く。「してみてほしいな」は「して」になる。 */
function plain(content) {
  let text = String(content ?? "").replace(/音声(?!ファイル|認識|入力|データ|合成)|ボイス/g, "声").replace(/[\s、。，．,.!！?？…〜～（）()「」]/g, "");
  const whole = text.replace(/[ねよな]+$/, "");
  while (POLITE.test(text) && text.replace(POLITE, "")) text = text.replace(POLITE, "");
  return { whole, text };
}

/**
 * 声の頼み。なければ null。
 * - make … 新しく作る / change … 今の声か、直前の案を直す
 * - tune … 作り直さず、速さ（voiceSpeed）か音量（voiceVolume）を変える。{ key, sign, strong }
 * - accept … 言葉で「この声にして」と頼まれた。決めるのはボタンなので、案内する
 * open は、直前に声の案を出しているか。hasVoice は声を登録しているか。aloud は、返事を声で読んでいるか。
 */
export function voiceRequest(content, { open = false, hasVoice = false, aloud = false } = {}) {
  const { whole, text } = plain(content);
  if (!text || text.length > MAX_REQUEST || REFUSE.test(whole)) return null;
  if (open && ACCEPT.test(text)) return { kind: "accept" };
  if (open || hasVoice) {
    for (const { inside, alone, key, sign } of TUNINGS) {
      if (text.length > MAX_FOLLOW || OTHER.test(whole)) break;
      if (SPEECH.test(whole) ? inside.test(text) : (open || aloud) && alone.test(text)) return { kind: "tune", key, sign, strong: /かなり|ずっと|とても/.test(whole) };
    }
  }
  if (OTHER.test(whole)) return null;
  if (CHANGE.test(text) || CHANGE.test(whole)) return { kind: "change" };
  if (CREATE.test(whole) && (ASKING.test(text) || ASKING.test(whole))) return { kind: "make" };
  if (open && text.length <= MAX_FOLLOW && FOLLOW.test(text)) return { kind: "change" };
  return null;
}

/** 速さか音量を、1段階変えた値。 */
export function tuned(value, { key, sign, strong }) {
  const { step, min, max } = STEPS[key];
  return Math.min(max, Math.max(min, Math.round((value + sign * step * (strong ? 2 : 1)) * 100) / 100));
}

export const VOICE_CAPTION_PROMPT = `あなたは、キャラクターの声を決める係です。声の特徴を、caption に日本語の短い1〜2文で書きます。この文を読んで、別のプログラムが声を作ります。
- 年ごろと性別、声の高さ、声の質、話し方の順に書く。声と関係のない設定（名前、職業、見た目、好きなもの）は書かない
- 「今の声の説明」があれば、頼まれた所だけを変え、ほかの特徴はそのまま残す
- 「別の声」とだけ頼まれたら、設定に合う範囲で、声の高さと声の質を変える
- 頼まれた特徴は必ず入れる。キャラクターの設定と違うときは、頼まれたほうに合わせる
- 実在の人や作品の名前は書かず、声の特徴だけを書く

例
設定: 元気な高校生の女の子 → 10代後半の女性。明るく高めの、はずむような声で、元気に話す。
今の声の説明: 20代の女性。やや高めの、澄んだ声で、明るく話す。 / 頼み: もう少し低く → 20代の女性。やや低めの、澄んだ声で、明るく話す。`;
export const VOICE_CAPTION_SCHEMA = { type: "object", properties: { caption: { type: "string", maxLength: 120 } }, required: ["caption"] };

export function voiceCaptionQuestion({ name, personality, speech, appearance }, { request, current }) {
  const part = (label, text, limit) => text && `${label}: ${text.replace(/\s+/g, " ").slice(0, limit)}`;
  return [
    "【キャラクターの設定】", part("名前", name, 40), part("性格と設定", personality, 800), part("口調", speech, 300), part("見た目", appearance, 200),
    current && `\n【今の声の説明】\n${current}`,
    `\n【頼み】\n${request}`,
  ].filter(Boolean).join("\n");
}

/** キャラクターに、声の機能があることを伝える。声の話をしたときだけ渡す。 */
export function voicePrompt({ name, voice }, content) {
  if (!/声|ボイス|しゃべ|喋|聞こえ|読み上げ/.test(content)) return "";
  const facts = voice
    ? `「${name}」には声がある。返事は、アプリの読み上げで声になる。相手が「もう少し低い声にして」「もっとゆっくり話して」と頼めば変わる。`
    : `「${name}」の声は、これから決めるところ。相手が「声を作って」と頼めば、アプリが声の案を出し、返事を声で読み上げられるようになる。`;
  return `【声について】\n${facts}\n声のことを聞かれたら、この事実を「${name}」の口調で伝える。「声がない」「声は出せない」「文字だけ」とは答えない。声を作った、変えたとは言わない。`;
}
