const ENDPOINT = "https://api.tavily.com";
const TIMEOUT_MS = 25000;
const MAX_QUERY = 200;
const FETCH_RESULTS = 8;
const MAX_RESULTS = 5;
const MAX_SEARCHES = 4;

class WebError extends Error {}

/** 比較用にURLをそろえる。Webページとして扱えないものは null。 */
export function normalizeUrl(input) {
  try {
    const url = new URL(String(input).trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hostname = url.hostname.replace(/\.+$/, ""); // 「x.com.」は「x.com」と同じ場所を指す
    // 家庭内や社内の機器の住所は外部サービスに渡さない
    if (!url.hostname.includes(".") || /^[\d.]+$/.test(url.hostname) || /\.(local|internal|lan|home|home\.arpa|localhost)$/i.test(url.hostname)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/** ページの文章から、画像、リンク先、メニューなど、答えに関係しない部分を除く。 */
export function cleanPage(text) {
  return String(text ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .split("\n")
    .filter((line) => !/^\s*(?:[*+-]\s*)?\[([^\]]{0,14})\]\([^)]*\)\s*$/.test(line)) // 短いリンクだけの行はメニューとみなす
    .join("\n")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** 文章に日付が書かれていて、どれも今日から離れているか。検索サービスは数か月前の写しを返すことがある。 */
export function isStale(text, now, days = 8) {
  const dates = [...text.matchAll(/(?:(20\d\d)\s*[年/-]\s*)?(\d{1,2})\s*[月/-]\s*(\d{1,2})(?=\s*日|[^\d/-]|$)/g)]
    .map(([, year, month, day]) => ({ year: Number(year) || null, month: Number(month), day: Number(day) }))
    .filter(({ month, day }) => month >= 1 && month <= 12 && day >= 1 && day <= 31);
  if (!dates.length) return false;
  // 年が書かれていなければ、今日にいちばん近い年とみなす
  const distance = ({ year, month, day }) => Math.min(...(year ? [year] : [-1, 0, 1].map((d) => now.getFullYear() + d))
    .map((y) => Math.abs(new Date(y, month - 1, day) - now) / 86400000));
  return dates.every((date) => distance(date) > days);
}

/** ユーザーが書いたURLと、これまでの検索で見つかったURLだけを集める。 */
export function knownUrls(messages) {
  const urls = new Set();
  const add = (value) => { const url = normalizeUrl(value); if (url) urls.add(url); };
  for (const message of messages) {
    if (message.role === "user") for (const [found] of message.content.matchAll(/https?:\/\/[^\s<>"'「」（）、。]+/g)) add(found);
    for (const tool of message.tools ?? []) if (tool.name === "web_search") for (const hit of tool.result?.results ?? []) add(hit.url);
  }
  return urls;
}

/** この会話に、PC内のファイルの内容や名前が含まれるか。usedFiles は、作業フォルダや参考ファイルを使って作られた回答に付く。 */
export function hasLocalData(messages, usesFiles) {
  return Boolean(usesFiles) || messages.some((m) => m.usedFiles || m.attachments?.length || m.tools?.some((t) => !/^(?:web|browser)_/.test(t.name)));
}

/**
 * AIが使うWeb検索。1回の回答につき1つ作る。通信先は検索サービスだけで、ページの取得もそこに依頼する。
 * 開けるURLを urls に限ることで、AIがURLに情報を埋め込んで外部へ送ることを防ぐ。
 */
export class WebTools {
  constructor({ fetch, urls, signal, apiKey = null, confirm = null, readLimit = 5000, now = () => new Date() }) {
    Object.assign(this, { fetch, urls, signal, apiKey, confirm, readLimit, now });
    this.searches = 0;
    this.shown = new Set();
  }

  async run(name, params, readLimit = this.readLimit) {
    this.readLimit = readLimit;
    try {
      if (name === "web_search") return await this.search(params ?? {});
      if (name === "web_read") return await this.read(params ?? {});
      return { error: "存在しない操作です" };
    } catch (error) {
      if (error instanceof WebError) return { error: error.message };
      if (this.signal.aborted) return { error: "停止されました" };
      return { error: error.name === "TimeoutError" ? "時間内に応答がありませんでした" : "インターネットに接続できませんでした" };
    }
  }

  async post(path, body) {
    const response = await this.fetch(ENDPOINT + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : { "X-Tavily-Access-Mode": "keyless" }) },
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    if (response.ok) return response.json();
    // 応答の本文にはAI向けの文章が含まれることがあるため、モデルには渡さない
    if (response.status === 401) throw new WebError("Web検索のAPIキーが正しくありません。設定を確認してください");
    if ([429, 432, 433].includes(response.status)) {
      throw new WebError(this.apiKey ? "Web検索の利用上限に達しました" : "Web検索の無料枠の上限に達しました。しばらく待つか、設定で無料のAPIキーを登録してください");
    }
    throw Object.assign(new WebError(`検索サービスでエラーが起きました（${response.status}）`), { status: response.status });
  }

  async search({ query, kind }) {
    let text = String(query ?? "").replace(/\s+/g, " ").trim();
    if (kind === "now") {
      // 今日の日付を入れると、日付だけが一致する無関係なページが上位に来る
      const now = this.now();
      text = text.replace(new RegExp(`(?:${now.getFullYear()}年)?\\s*${now.getMonth() + 1}月${now.getDate()}日の?`, "g"), "").replace(/\s+/g, " ").trim() || text;
    }
    if (!text) throw new WebError("検索する言葉がありません");
    if (text.length > MAX_QUERY) throw new WebError(`検索する言葉は${MAX_QUERY}文字以内にしてください`);
    // 小さいモデルは似た検索を延々と繰り返すことがあるため、回数を区切ってページを読むほうへ進ませる
    if (this.searches >= MAX_SEARCHES) throw new WebError("検索の回数が上限に達しました。見つかったページを web_read で読むか、わかった範囲で答えてください");
    if (this.confirm && !await this.confirm({ action: "web", query: text })) return { error: "ユーザーが許可しなかったため、検索していません", denied: true };
    this.searches++;
    const found = (await this.fetchResults(text, kind)).flatMap((r) => {
      const url = normalizeUrl(r.url);
      return url ? [{ title: String(r.title ?? "").slice(0, 150), url, date: r.published_date, score: Number(r.score) || 0, text: cleanPage(r.content) }] : [];
    });
    const best = Math.max(0, ...found.map((r) => r.score));
    const related = found.filter((r) => r.score >= best * 0.6);
    const fresh = kind === "now" ? related.filter((r) => !isStale(r.text, this.now())) : related;
    const picked = (fresh.length ? fresh : related).slice(0, MAX_RESULTS);
    const length = Math.floor(this.readLimit * 1.2 / Math.max(3, picked.length));
    const hits = picked.map(({ score: _score, date, ...r }) => {
      this.urls.add(r.url);
      return { ...r, ...(date && { date: String(date).slice(0, 30) }), text: r.text.slice(0, length) };
    });
    if (!hits.length) return { results: [], note: "見つかりませんでした" };
    const isNew = hits.some((hit) => !this.shown.has(hit.url));
    for (const hit of hits) this.shown.add(hit.url);
    return {
      results: hits,
      note: isNew
        ? `${kind === "now" && !fresh.length ? "どれも古い情報の可能性があります。日付を確かめてください。" : ""}これは抜粋です。答えが書かれていなければ、次は web_read でいちばん関係のありそうなurlを開いてください`
        : "前と同じ結果です。検索をやり直さず、web_read でurlを開いて本文を読んでください",
    };
  }

  /** kind に合わせて新しさの条件を付ける。条件付きで見つからなければ、条件なしで探し直す。 */
  async fetchResults(query, kind) {
    const base = {
      query, max_results: FETCH_RESULTS, search_depth: "basic",
      ...(/[\u3040-\u30ff\u4e00-\u9fff]/.test(query) && { country: "japan", language: "ja" }),
    };
    const freshness = { news: { time_range: "week" }, now: { max_age_hours: 3 } }[kind];
    if (freshness) {
      try {
        const { results = [] } = await this.post("/search", { ...base, ...freshness });
        if (results.length) return results;
      } catch (error) {
        // 434は、最新ページの取得が混み合っているとき。それ以外は検索し直しても同じなので伝える
        if (error.status !== 434 && error.status !== 400) throw error;
      }
    }
    return (await this.post("/search", base)).results ?? [];
  }

  async read({ url: input, part }) {
    const url = normalizeUrl(input);
    if (!url || !this.urls.has(url)) throw new WebError("開けるのは、検索結果にあるURLか、ユーザーが書いたURLだけです。先に web_search で探してください");
    const { results = [] } = await this.post("/extract", { urls: [url], format: "markdown", extract_depth: "basic" });
    const text = cleanPage(results[0]?.raw_content);
    if (!text) throw new WebError("このページの内容は読み取れませんでした");
    const parts = Math.ceil(text.length / this.readLimit);
    const index = Math.min(Math.max(1, Math.trunc(Number(part) || 1)), parts);
    return { url, content: text.slice((index - 1) * this.readLimit, index * this.readLimit), part: `${index} / ${parts}` };
  }
}
