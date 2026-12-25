const ENDPOINT = "https://api.tavily.com";
const TIMEOUT_MS = 25000;
const MAX_QUERY = 200;
const MAX_RESULTS = 5;
const MAX_SEARCHES = 4;

class WebError extends Error {}

/** 比較用にURLをそろえる。Webページとして扱えないものは null。 */
export function normalizeUrl(input) {
  try {
    const url = new URL(String(input).trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    // 家庭内や社内の機器の住所は外部サービスに渡さない
    if (!url.hostname.includes(".") || /^[\d.]+$/.test(url.hostname) || /\.(local|internal|lan|home|localhost)$/i.test(url.hostname)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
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
  return Boolean(usesFiles) || messages.some((m) => m.usedFiles || m.attachments?.length || m.tools?.some((t) => !t.name.startsWith("web_")));
}

/**
 * AIが使うWeb検索。1回の回答につき1つ作る。通信先は検索サービスだけで、ページの取得もそこに依頼する。
 * 開けるURLを urls に限ることで、AIがURLに情報を埋め込んで外部へ送ることを防ぐ。
 */
export class WebTools {
  constructor({ fetch, urls, signal, apiKey = null, confirm = null, readLimit = 5000 }) {
    Object.assign(this, { fetch, urls, signal, apiKey, confirm, readLimit });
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
    throw new WebError(`検索サービスでエラーが起きました（${response.status}）`);
  }

  async search({ query }) {
    const text = String(query ?? "").replace(/\s+/g, " ").trim();
    if (!text) throw new WebError("検索する言葉がありません");
    if (text.length > MAX_QUERY) throw new WebError(`検索する言葉は${MAX_QUERY}文字以内にしてください`);
    // 小さいモデルは似た検索を延々と繰り返すことがあるため、回数を区切ってページを読むほうへ進ませる
    if (this.searches >= MAX_SEARCHES) throw new WebError("検索の回数が上限に達しました。見つかったページを web_read で読むか、わかった範囲で答えてください");
    if (this.confirm && !await this.confirm({ action: "web", query: text })) throw new WebError("ユーザーが許可しなかったため、検索していません");
    this.searches++;
    const { results = [] } = await this.post("/search", { query: text, max_results: MAX_RESULTS, search_depth: "basic" });
    const hits = results.flatMap((r) => {
      const url = normalizeUrl(r.url);
      if (!url) return [];
      this.urls.add(url);
      return [{ title: String(r.title ?? "").slice(0, 150), url, text: String(r.content ?? "").slice(0, Math.floor(this.readLimit / MAX_RESULTS)) }];
    });
    if (!hits.length) return { results: [], note: "見つかりませんでした" };
    const isNew = hits.some((hit) => !this.shown.has(hit.url));
    for (const hit of hits) this.shown.add(hit.url);
    return {
      results: hits,
      note: isNew
        ? "これは抜粋です。答えが書かれていなければ、次は web_read でいちばん関係のありそうなurlを開いてください"
        : "前と同じ結果です。検索をやり直さず、web_read でurlを開いて本文を読んでください",
    };
  }

  async read({ url: input, part }) {
    const url = normalizeUrl(input);
    if (!url || !this.urls.has(url)) throw new WebError("開けるのは、検索結果にあるURLか、ユーザーが書いたURLだけです。先に web_search で探してください");
    const { results = [] } = await this.post("/extract", { urls: [url], format: "markdown", extract_depth: "basic" });
    const text = String(results[0]?.raw_content ?? "").trim();
    if (!text) throw new WebError("このページの内容は読み取れませんでした");
    const parts = Math.ceil(text.length / this.readLimit);
    const index = Math.min(Math.max(1, Math.trunc(Number(part) || 1)), parts);
    return { url, content: text.slice((index - 1) * this.readLimit, index * this.readLimit), part: `${index} / ${parts}` };
  }
}
