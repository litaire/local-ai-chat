import { normalizeUrl } from "./web.js";

export const MAX_ACTIONS = 30;
const MAX_PART = 3000;
const MAX_TEXT = 2000;

/** 購入や支払いの確定。AIには押させず、本人に代わる。 */
const PURCHASE = /購入|注文(?:を|の|内容を)?(?:確定|する)|ご?注文(?:手続|へ)|支払|決済|課金|レジ(?:へ|に|で|$)|今すぐ買|定期便|入札|チャージ|送金|振込|振り込|buy\b|place (?:your )?order|\bpay\b|pay now|purchase|checkout|check out|complete order|start (?:my )?(?:free )?trial|subscribe now/i;
/** 購入の話題を扱うだけのリンク。 */
const ABOUT_PURCHASE = /履歴|方法|について|ガイド|案内|ヘルプ|規約|とは|how|history|help|guide|about/i;
/** リンクでも、押すと内容が変わることが多いもの。 */
const CHANGING = /削除|退会|解約|ログアウト|サインアウト|登録解除|配信停止|取り消|投稿|送信|フォロー|いいね|申し込|申込|予約する|予約を確定|寄付|カートに|log ?out|sign ?out|delete|remove|unsubscribe|\bpost\b|\bsend\b|follow|\blike\b|donate|add to (?:cart|basket)/i;
/** 見た目だけが変わるボタン。これ以外のボタンは、押す前に確認する。 */
const HARMLESS = /^(?:もっと(?:見る|読む|表示).*|続きを(?:見る|読む|表示).*|さらに.*表示.*|すべて(?:見る|表示).*|閉じる|とじる|メニュー.*|目次|次へ?|前へ?|次の?ページ.*|前の?ページ.*|戻る|展開.*|開く|詳細.*|検索を(?:開く|表示).*|[<>‹›«»×✕]|\d{1,3}|close|menu|more|show (?:more|all).*|(?:load|read|see|view) more.*|next|prev(?:ious)?|back|expand|collapse|open menu.*|dismiss)$/i;
/** 自動の操作を禁じている、または凍結のおそれがあるサイト。AIには操作させない。 */
const BANNED = /(?:^|\.)(?:x|twitter)\.com$/;

/** 許可を覚える単位。www. の有無は区別しない。 */
export const siteOf = (url) => new URL(url).hostname.replace(/\.+$/, "").replace(/^www\./, "");

/** AIが開けるWebページのURLにそろえる。開けないものは null。 */
export function pageUrl(input) {
  const text = String(input ?? "").trim();
  const url = /^https?:/i.test(text) ? text : /^[\w-]+(?:\.[\w-]+)+(?:[/?#]|$)/.test(text) ? `https://${text}` : null;
  if (!url || !normalizeUrl(url)) return null;
  const target = new URL(url);
  target.hostname = target.hostname.replace(/\.+$/, "");
  return target.href;
}

/** カード番号の形をした数字が含まれるか（末尾の検査数字で確かめる）。 */
export function hasCardNumber(text) {
  return (String(text).normalize("NFKC").match(/\d(?:[ -]?\d){12,18}/g) ?? []).some((found) => {
    const digits = [...found.replace(/\D/g, "")].reverse().map(Number);
    return digits.reduce((sum, d, i) => sum + (i % 2 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0) % 10 === 0;
  });
}

/** 全角の英字や、「購 入」のような間の空白で、見分けが外れないようにする。 */
const plainLabel = (label) => label.normalize("NFKC").replace(/(?<=[^\x00-\x7f])\s+(?=[^\x00-\x7f])/g, "").trim();

const isPurchase = (label, link) => PURCHASE.test(label) && !(link && (ABOUT_PURCHASE.test(label) || label.length > 20));

/** 押してよいか。free はそのまま、confirm は本人に確認、self は本人が行う。 */
export function judgeClick({ label: shown, link, toggle, submits, form, checkout, file }) {
  const label = plainLabel(shown);
  if (file || isPurchase(label, link)) return "self";
  if (submits) return checkout || isPurchase(plainLabel(form?.button ?? "")) ? "self" : "confirm";
  if (link) return CHANGING.test(label) ? "confirm" : "free";
  return toggle || (HARMLESS.test(label) && !CHANGING.test(label)) ? "free" : "confirm";
}

/** 入力した後にEnterで送ってよいか。 */
export const judgeEnter = ({ form, checkout }) => (checkout || isPurchase(plainLabel(form?.button ?? "")) ? "self" : "confirm");

const HANDOFF = {
  secret: "パスワードやカード情報などは、AIには入力できません。ご自身で入力してください。",
  purchase: "購入や支払いに関わる操作は、AIにはできません。ご自身で確かめて操作してください。",
  file: "ファイルの選択は、AIにはできません。ご自身で操作してください。",
};
const TOOK_OVER = "ユーザーが自分で操作しました。頼まれた操作は実行していません。今のページを見て、続きを判断してください";

/**
 * AIによるブラウザの操作。1回の回答につき1つ作る。ページに触れる処理は pane（browser.js）が行い、ここでは何を許すかを決める。
 * サイトを初めて開くとき、送信や投稿のとき、本人の書いていないURLを開くときは confirm で確認する。
 * パスワードと支払いは handoff で本人に代わる。
 */
export class BrowserTools {
  constructor({ pane, urls, sites, allowSite, confirm, checkText, handoff, onAction = () => {} }) {
    Object.assign(this, { pane, urls, sites, allowSite, confirm, checkText, handoff, onAction });
    this.count = 0;
    this.takeover = null; // 本人が操作している間だけ存在する Promise
  }

  async run(name, params, readLimit = MAX_PART) {
    this.limit = Math.min(MAX_PART, readLimit);
    this.label = ""; // 操作した場所の名前
    try {
      const action = { browser_open: "open", browser_read: "read", browser_click: "click", browser_type: "type", browser_back: "back", browser_tab: "tab", browser_handoff: "ask" }[name];
      if (!action) return { error: "存在しない操作です" };
      if (await this.waitForUser()) return this.pane.stopped() ? { error: "停止されました" } : await this.look({ note: TOOK_OVER });
      if (this.count >= MAX_ACTIONS) return { error: `1回の依頼で操作できる回数（${MAX_ACTIONS}回）に達しました。ここまでにわかったことをまとめて、ユーザーに伝えてください` };
      this.onAction(++this.count);
      return await this[action](params ?? {});
    } catch (error) {
      if (this.pane.stopped()) return { error: "停止されました" };
      return { error: error.message };
    } finally {
      await this.pane.call("mark").catch(() => {});
    }
  }

  /** 本人が操作している間は待つ。待ったら true。 */
  async waitForUser() {
    if (!this.takeover) return false;
    while (this.takeover) await this.takeover;
    return true;
  }

  /** このサイトをAIに使わせてよいか、初めてなら確認する。 */
  async ensureSite(url) {
    if (!pageUrl(url)) throw new Error("家庭内の機器やPC内のページなど、Webサイト以外は操作できません");
    const site = siteOf(url);
    if (BANNED.test(site)) throw new Error(`${site}は、自動での操作をルールで制限しているため、AIでは操作できません。ユーザーにそう伝えてください`);
    if (this.sites.has(site)) return false;
    if (!await this.confirm({ action: "browser-site", site, url })) throw new Error(`ユーザーが許可しなかったため、${site}は使えません`);
    this.sites.add(site);
    await this.allowSite(site);
    return true;
  }

  /** 操作の後の動きが落ち着くのを待つ。許可のないサイトへ移ろうとして止めていたら、確認してから開く。 */
  async follow() {
    for (let i = 0; i < 5; i++) {
      const { blocked, failed, refused, notice } = await this.pane.settle();
      if (notice) this.notice = notice; // ダウンロードの結果
      if (refused) throw new Error(REFUSED);
      if (!blocked) {
        if (failed) throw new Error(`ページを開けませんでした（${failed}）`);
        return;
      }
      await this.ensureSite(blocked);
      this.pane.load(blocked);
    }
    throw new Error("ページの移動が続くため、止めました");
  }

  /** 今のページの文章を返す。 */
  async look({ part, near, scroll, note } = {}) {
    const { url, tabs } = this.pane.current();
    if (!url) return { ...(note && { note }), error: "まだページを開いていません。browser_open でURLを開いてください" };
    await this.ensureSite(url);
    const page = await this.pane.call("read", { part, near, scroll, limit: this.limit });
    note = [this.notice, note].filter(Boolean).join("。");
    this.notice = null;
    const more = page.part < page.parts ? `続きは browser_read で part に ${page.part + 1} を指定すると読めます` : "";
    return {
      url: page.url, title: page.title, ...(tabs.length > 1 && { tabs: tabs.map((t, i) => `${i + 1}: ${t.title || t.url}${t.active ? "（表示中）" : ""}`).join(" / ") }),
      text: page.text || "（文字がありません）", part: `${page.part} / ${page.parts}`, ...((note || more) && { note: [note, more].filter(Boolean).join("。") }),
    };
  }

  async open({ url: input }) {
    const url = pageUrl(input);
    if (!url) throw new Error("このURLは開けません。https:// から始まるWebサイトのURLを指定してください");
    // URLに会話の内容を埋め込んで送れないよう、本人も検索結果も示していないURLは、見せてから開く
    const known = this.urls.has(normalizeUrl(url)) || new URL(url).href === `${new URL(url).origin}/`;
    if (!await this.ensureSite(url) && !known && !await this.confirm({ action: "browser-url", site: siteOf(url), url })) return denied();
    this.pane.load(url);
    await this.follow();
    return this.look({ part: 1 });
  }

  async read({ part }) {
    const { url } = this.pane.current();
    if (url) await this.ensureSite(url);
    const wanted = Math.max(1, Math.trunc(Number(part) || 1));
    const page = await this.look({ part: wanted, scroll: true });
    if (page.error || wanted <= Number(page.part.split(" / ")[1])) return page;
    // 下まで動かすと続きが読み込まれるページがある
    await this.pane.call("bottom");
    await this.follow();
    const next = await this.look({ part: wanted });
    return wanted <= Number(next.part.split(" / ")[1]) ? next : { ...next, note: "続きはありません。これが最後の部分です" };
  }

  async target(number) {
    const { url } = this.pane.current();
    if (!url) throw new Error("まだページを開いていません。browser_open でURLを開いてください");
    await this.ensureSite(url);
    const facts = await this.pane.call("inspect", { number });
    if (!facts) throw new Error(`[${number}] は今のページにありません。browser_read で読み直して、[ ] の中の番号を指定してください`);
    this.label = facts.label.slice(0, 60) || "名前のない場所";
    if (facts.disabled) throw new Error(`[${number}]「${facts.label}」は、今は使えません。先に必要な入力や選択をしてください`);
    await this.pane.call("mark", { number });
    return facts;
  }

  /** 本人に操作を代わり、終わったら今のページを返す。 */
  async leave(reason) {
    await this.handoff(reason);
    await this.waitForUser();
    return this.look({ note: "ユーザーが自分で操作しました。今のページを見て、続きを判断してください" });
  }

  /** 送信してよいかを確かめる。だめなら、代わりに返す結果を返す。 */
  async refuse(verdict, facts, request) {
    if (verdict === "self") return this.leave(facts.file ? HANDOFF.file : HANDOFF.purchase);
    if (verdict !== "confirm") return null;
    const { url } = this.pane.current();
    return await this.confirm({ ...request, site: siteOf(url), label: facts.label, button: facts.form?.button, fields: facts.form?.fields ?? [] }) ? null : denied();
  }

  /** 操作を行う。approved でない操作で送信が始まったら、pane が止めて確認する。 */
  async perform(method, args, approved) {
    this.pane.allowPost(approved);
    try {
      if (!await this.pane.call(method, args)) throw new Error("操作する場所が見つかりませんでした。browser_read で読み直してください");
      await this.follow();
    } finally {
      this.pane.allowPost(false);
    }
  }

  async click({ number }) {
    const facts = await this.target(number);
    if (facts.editable && !facts.submits) throw new Error(`[${number}] は入力欄です。文字を入れるには browser_type を使ってください`);
    const before = this.pane.current().url;
    const verdict = judgeClick(facts);
    const refused = await this.refuse(verdict, facts, { action: "browser-send" });
    if (refused) return refused;
    await this.perform("click", { number }, verdict === "confirm");
    return this.look(this.pane.current().url === before ? { near: number } : { part: 1 });
  }

  async type({ number, text, enter }) {
    const facts = await this.target(number);
    const value = String(text ?? "").slice(0, MAX_TEXT);
    if (facts.secret || hasCardNumber(value)) return this.leave(HANDOFF.secret);
    if (!facts.editable && !facts.select) throw new Error(`[${number}] は入力欄ではありません。押すには browser_click を使ってください`);
    if (this.checkText && !facts.select && value && !await this.confirm({ action: "browser-type", site: siteOf(this.pane.current().url), label: facts.label, text: value })) return denied();
    const typed = await this.pane.call("type", { number, text: value });
    if (typeof typed === "string") throw new Error(`「${value}」は${typed}。候補の中の言葉を、そのまま指定してください`);
    await this.follow();
    const before = this.pane.current().url;
    if (enter === true && !facts.select) {
      const filled = await this.pane.call("inspect", { number });
      if (filled) {
        const fields = filled.form?.fields.length ? filled.form.fields : [{ label: facts.label, value }];
        const shown = { ...filled, form: { button: filled.form?.button, fields } };
        const refused = await this.refuse(judgeEnter(filled), shown, { action: "browser-send", enter: true });
        if (refused) return refused;
        await this.perform("enter", { number }, true);
      }
    }
    return this.look(this.pane.current().url === before ? { near: number } : { part: 1 });
  }

  async back() {
    if (!this.pane.back()) throw new Error("前のページはありません");
    await this.follow();
    return this.look({ part: 1 });
  }

  async tab({ number }) {
    if (!this.pane.select(Math.trunc(Number(number)) - 1)) throw new Error("その番号のタブはありません");
    await this.follow();
    return this.look({ part: 1 });
  }

  ask({ reason }) {
    return this.leave(String(reason ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || "ここからはご自身で操作してください。");
  }
}

const REFUSED = "ユーザーが許可しなかったため、実行していません。同じ操作を繰り返さず、どうするかをユーザーに聞いてください";
const denied = () => ({ error: REFUSED, denied: true });

/** 会話の記録に残す結果。target は操作した場所の名前。ページの文章は、会話が大きくなりすぎるため残さない。 */
export const toRecord = ({ text: _text, note: _note, tabs: _tabs, ...result }, target) => ({ ...result, ...(target && { target }) });

const OLD_PAGE = "（前に見たページの内容は省略）";
const isPage = (item) => item?.type === "functionCall" && item.name.startsWith("browser_") && item.result?.text && item.result.text !== OLD_PAGE;

/**
 * ページの文章で会話の長さがいっぱいになったときに、古いページの文章から省く。
 * それでも入らなければ、古いやり取りを除く。最後の依頼と、いちばん新しいページは残す。
 */
export function shrinkPages({ chatHistory, maxTokensCount, tokenizer, chatWrapper }) {
  const history = structuredClone(chatHistory);
  const fits = () => chatWrapper.generateContextState({ chatHistory: history }).contextText.tokenize(tokenizer).length <= maxTokensCount * 0.8;
  const calls = history.flatMap((item) => (item.type === "model" ? item.response : [])).filter(isPage);
  for (const call of calls.slice(0, -1)) {
    call.result = { ...call.result, text: OLD_PAGE };
    delete call.result.note;
  }
  while (!fits()) {
    const lastUser = history.findLastIndex((item) => item.type === "user");
    const oldest = history.findIndex((item, i) => item.type !== "system" && i < lastUser);
    // 依頼と返事を組で除く
    if (oldest >= 0) history.splice(oldest, history.findIndex((item, i) => i > oldest && item.type === "user") - oldest);
    else {
      const response = history.at(-1).type === "model" ? history.at(-1).response : [];
      if (response.length <= 2) break;
      response.shift();
    }
  }
  return { chatHistory: history };
}
