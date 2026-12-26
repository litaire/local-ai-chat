// 開いたページの中で動かす処理。ページ自身のプログラムからは見えない場所（isolated world）で実行する。
// ページの文字と、操作できる場所（番号付き）を文章にして返し、番号で指定された場所を操作する。

/** ページの中に作る操作用の道具。外の変数は使えない（文字列にして送るため）。 */
function createAgent() {
  const LABEL = 80;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS", "VIDEO", "AUDIO", "OBJECT", "EMBED", "HEAD"]);
  const BLOCK = /^(?:block|flex|grid|list-item|table|table-row|table-caption|flow-root)$/;
  const CONTROL = "a[href], button, input:not([type=hidden]), textarea, select, summary, [contenteditable=''], [contenteditable=true], [onclick], "
    + ["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "switch", "option", "combobox", "textbox", "searchbox"].map((role) => `[role=${role}]`).join(", ");
  const SECRET = /passw|パスワード|暗証|cvv|cvc|security.?code|セキュリティ.?(?:コード|番号)|card.?(?:number|no\b|num)|カード.?番号|有効期限|口座番号|マイナンバー|ワンタイム|認証コード|確認コード|one.?time|\b(?:otp|pin)\b/i;
  const numbers = new WeakMap();
  const elements = new Map();
  let next = 1;
  let marked = null;

  const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const short = (text, max = LABEL) => (text.length > max ? `${text.slice(0, max)}…` : text);
  const roleOf = (el) => el.getAttribute("role") ?? "";

  function isVisible(el) {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const { width, height } = el.getBoundingClientRect();
    return (width > 1 && height > 1) || getComputedStyle(el).display === "contents" || el.scrollHeight > 1;
  }

  function numberOf(el) {
    if (!numbers.has(el)) {
      numbers.set(el, next);
      elements.set(next, new WeakRef(el));
      next++;
    }
    return numbers.get(el);
  }

  function find(number) {
    const el = elements.get(Number(number))?.deref();
    return el?.isConnected ? el : null;
  }

  const isEditable = (el) => el.isContentEditable || el.matches("textarea, [role=textbox], [role=searchbox]") || (el.matches("input") && !/^(?:button|submit|reset|image|checkbox|radio|file|range|color)$/.test(el.type));

  function labelOf(el) {
    const refs = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => el.getRootNode().getElementById?.(id)?.textContent);
    const named = clean(refs.join(" ")) || clean(el.getAttribute("aria-label"));
    if (named) return named;
    if (el.matches("input, textarea, select")) {
      if (/^(?:button|submit|reset|image)$/.test(el.type)) return clean(el.value) || clean(el.alt) || clean(el.title) || (el.type === "submit" ? "送信" : "");
      const labels = clean([...(el.labels ?? [])].map((label) => [...label.childNodes].filter((n) => !n.contains?.(el)).map((n) => n.textContent).join(" ")).join(" "));
      return labels || clean(el.placeholder) || clean(el.title) || clean(el.name);
    }
    if (isEditable(el)) return clean(el.getAttribute("placeholder") ?? el.getAttribute("aria-placeholder")) || clean(el.title);
    return clean(el.innerText) || clean([...el.querySelectorAll("img[alt], svg title")].map((n) => n.alt ?? n.textContent).join(" ")) || clean(el.title);
  }

  /** 本人だけが入力する欄（パスワード、カード番号など）か。 */
  function isSecret(el) {
    if (!isEditable(el) && !el.matches("select")) return false;
    return el.type === "password" || /^(?:cc-|current-password|new-password|one-time-code)/.test(el.getAttribute("autocomplete")?.trim().split(/\s+/).at(-1) ?? "")
      || SECRET.test([labelOf(el), el.name, el.id, el.placeholder].join(" "));
  }

  const valueOf = (el) => (el.matches("select") ? clean(el.selectedOptions[0]?.textContent) : clean(el.isContentEditable ? el.innerText : el.value));

  function describeControl(el) {
    const number = numberOf(el);
    const label = short(labelOf(el));
    const state = [el.disabled || el.ariaDisabled === "true" ? "使えない" : "", el.ariaExpanded === "true" ? "開いている" : "", el.ariaSelected === "true" ? "選択中" : ""].filter(Boolean).join("・");
    const note = state && `（${state}）`;
    if (el.matches("input[type=file]")) return `[${number} ファイル選択]${label}`;
    if (el.matches("input[type=checkbox], input[type=radio], [role=checkbox], [role=radio], [role=switch]")) return `[${number} チェック]${label}（${el.checked || el.ariaChecked === "true" ? "オン" : "オフ"}）`;
    if (el.matches("select")) {
      const options = [...el.options].map((o) => clean(o.textContent)).filter(Boolean);
      return `[${number} 選択]${label}＝「${short(valueOf(el), 40)}」（候補: ${options.slice(0, 15).map((o) => short(o, 30)).join(" / ")}${options.length > 15 ? " …" : ""}）`;
    }
    if (isEditable(el)) {
      const value = valueOf(el);
      return `[${number} 入力]${label}＝${isSecret(el) ? `（本人が入力する欄${value ? "・入力済み" : ""}）` : `「${short(value, 60)}」`}${note}`;
    }
    if (isLink(el)) return `[${number}]${label || `名前なし（${short(el.closest("a[href]").host + el.closest("a[href]").pathname, 40)}）`}${note}`;
    return `[${number} ボタン]${label || "名前なし"}${note}`;
  }

  /** クリックすると、別のページへ移るだけのリンクか。 */
  function isLink(el) {
    const link = el.closest("a[href]");
    if (!link || !/^(?:|link)$/.test(roleOf(el)) || !/^https?:$/.test(link.protocol)) return false;
    return !/^#?$/.test(link.getAttribute("href").trim());
  }

  const childrenOf = (node) => (node.shadowRoot ? node.shadowRoot.childNodes : node.nodeName === "SLOT" && node.assignedNodes().length ? node.assignedNodes() : node.childNodes);

  /** ページを文章にする。places は、文章の位置と、そこにある要素。 */
  function write() {
    let text = "";
    const places = [];
    const seen = new Set();
    let frames = 0;
    const newline = () => { if (text && !text.endsWith("\n")) text += "\n"; };
    const add = (part) => { text += /[\s\]]$/.test(text) || !text ? part.trimStart() : part; };

    function visit(node, pointer) {
      if (node.nodeType === Node.TEXT_NODE) {
        const part = node.data.replace(/\s+/g, " ");
        if (part.trim()) add(part);
        else if (text && !/\s$/.test(text)) text += " ";
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.nodeName.toUpperCase()) || seen.has(node)) return;
      seen.add(node);
      if (node.nodeName === "IFRAME") {
        if (isVisible(node) && node.getBoundingClientRect().height > 60) frames++;
        return;
      }
      if (node.nodeName === "BR") return newline();
      if (node.ariaHidden === "true" && !node.matches(CONTROL)) return;
      if (!isVisible(node)) return;
      const start = text.length;
      const style = getComputedStyle(node);
      const block = BLOCK.test(style.display);
      if (block) {
        newline();
        places.push([text.length, node]);
      }
      const pointing = style.cursor === "pointer";
      // 役割の書かれていないボタンは、マウスの形で見分ける
      const plain = pointing && !pointer && !node.querySelector(CONTROL) && clean(node.innerText).length <= LABEL && Boolean(labelOf(node)) && node.nodeName !== "LABEL" && !node.closest("pre, code");
      if (node.matches(CONTROL) || plain) {
        if (!block) places.push([text.length, node]);
        if (text && !/\s$/.test(text)) text += " ";
        text += `${describeControl(node)} `;
        // 編集できる欄やボタンの中の文字は、名前として書いてある。記事全体を包むリンクなど、長いものだけ中身も書く
        if (!isEditable(node) && !node.matches("select") && clean(node.innerText).length > LABEL * 2) for (const child of childrenOf(node)) visit(child, true);
      } else {
        const heading = /^H([1-6])$/.exec(node.nodeName);
        if (heading) text += `${"#".repeat(Number(heading[1]))} `;
        if (node.nodeName === "LI") text += "- ";
        if (/^T[DH]$/.test(node.nodeName) && node.previousElementSibling) add(" | ");
        for (const child of childrenOf(node)) visit(child, pointing);
      }
      // 表の1行は、文章でも1行にする
      const row = node.nodeName === "TR" && text.slice(start);
      if (row && row.length < 600 && row.trim().includes("\n")) {
        text = `${text.slice(0, start)}${row.startsWith("\n") ? "\n" : ""}${row.trim().replace(/\s*\n\s*/g, " ")}`;
        for (const place of places) if (place[0] > start) place[0] = start;
      }
      if (block) newline();
    }

    // 前面に出ている案内、本文、残り（メニューなど）の順に並べる
    const front = [...document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog]")].filter(isVisible);
    const main = document.querySelector("main, [role=main], article");
    for (const [title, roots] of [["前面に出ている案内", front], ["", main && isVisible(main) ? [main] : []], [main || front.length ? "ページのほかの部分（メニューなど）" : "", document.body ? [document.body] : []]]) {
      const before = text.length;
      newline();
      if (title) text += `--- ${title} ---\n`;
      const start = text.length;
      for (const root of roots) visit(root, false);
      if (text.length === start) text = text.slice(0, before);
    }
    if (frames) text += `\n（ページに埋め込まれた枠が${frames}個あり、中は読めません）`;
    return { text, places };
  }

  /** limit 文字ごとに、行の切れ目で分ける。 */
  function split(text, limit) {
    const starts = [0];
    while (text.length - starts.at(-1) > limit) {
      const from = starts.at(-1);
      const cut = text.lastIndexOf("\n", from + limit);
      starts.push(cut > from + limit / 2 ? cut + 1 : from + limit);
    }
    return starts;
  }

  /** part 番目の部分を返す。near があれば、その番号の場所がある部分を返す。 */
  function read({ part = 1, limit, near, scroll }) {
    const { text, places } = write();
    const starts = split(text, limit);
    const target = near && find(near);
    const at = target ? places.findLast(([, el]) => el === target || el.contains(target))?.[0] : undefined;
    const index = at === undefined ? Math.min(Math.max(1, part), starts.length) : starts.findLastIndex((start) => start <= at) + 1;
    const start = starts[index - 1];
    if (scroll) {
      if (index === 1) scrollTo({ top: 0 });
      else places.find(([position]) => position >= start)?.[1].scrollIntoView({ block: "start" });
    }
    return {
      url: location.href, title: short(clean(document.title), 100), part: index, parts: starts.length,
      text: text.slice(start, starts[index] ?? text.length).replace(/[ \t]+/g, " ").replace(/ \n/g, "\n").trim(),
    };
  }

  const fieldsOf = (form) => [...(form?.elements ?? [])]
    .filter((el) => el.matches("input:not([type=hidden], [type=submit], [type=button], [type=image], [type=reset]), textarea, select") && (!/^(?:checkbox|radio)$/.test(el.type) || el.checked))
    .map((el) => ({ label: short(labelOf(el), 40), value: isSecret(el) ? "（本人が入力した内容）" : /^(?:checkbox|radio)$/.test(el.type) ? "オン" : valueOf(el).slice(0, 1000) }))
    .filter((field) => field.value).slice(0, 20);

  /** 操作の前に、確認が必要かを決めるための情報。 */
  function inspect({ number }) {
    const el = find(number);
    if (!el) return null;
    const form = el.form ?? el.closest("form");
    const submit = form && [...form.elements].find((n) => n.matches("button:not([type]), [type=submit], [type=image]"));
    const checkout = [...document.querySelectorAll("input")].some((n) => /^cc-/.test(n.getAttribute("autocomplete") ?? "") || /card.?(?:number|no\b)|カード.?番号/i.test([n.name, n.id, n.placeholder].join(" ")));
    return {
      label: short(labelOf(el), 200), link: isLink(el) ? el.closest("a[href]").href : null,
      editable: isEditable(el), select: el.matches("select"), file: el.matches("input[type=file]"), secret: isSecret(el),
      disabled: Boolean(el.disabled) || el.ariaDisabled === "true",
      toggle: el.matches("summary, input[type=checkbox], input[type=radio], [role=tab], [role=checkbox], [role=radio], [role=option], [role=combobox], [aria-expanded], [aria-haspopup]"),
      submits: Boolean(form && el.matches("button:not([type]), button[type=submit], input[type=submit], input[type=image]")),
      form: form ? { button: submit ? short(labelOf(submit), 100) : "", fields: fieldsOf(form) } : null, checkout,
    };
  }

  /** 操作する場所を枠で示す。number を省くと枠を消す。 */
  function mark({ number } = {}) {
    if (marked) {
      marked.el.style.outline = marked.outline;
      marked.el.style.outlineOffset = marked.offset;
      marked = null;
    }
    const el = number && find(number);
    if (!el) return;
    marked = { el, outline: el.style.outline, offset: el.style.outlineOffset };
    el.scrollIntoView({ block: "center" });
    el.style.outline = "3px solid #e8710a";
    el.style.outlineOffset = "2px";
  }

  function click({ number }) {
    const el = find(number);
    if (!el) return false;
    el.scrollIntoView({ block: "center" });
    const { left, top, width, height } = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: left + width / 2, clientY: top + height / 2, button: 0 };
    for (const type of ["pointerover", "pointerenter", "mouseover", "pointermove", "mousemove", "pointerdown", "mousedown"]) {
      el.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { ...init, ...(type.startsWith("pointer") && { pointerId: 1, isPrimary: true, pointerType: "mouse" }) }));
    }
    el.focus?.({ preventScroll: true });
    el.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerId: 1, isPrimary: true, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mouseup", init));
    el.click();
    return true;
  }

  function type({ number, text }) {
    const el = find(number);
    if (!el) return false;
    el.focus({ preventScroll: true });
    if (el.matches("select")) {
      const wanted = clean(text);
      const options = [...el.options];
      const option = options.find((o) => clean(o.textContent) === wanted || o.value === wanted) ?? options.find((o) => wanted && clean(o.textContent).includes(wanted));
      if (!option) return "候補にありません";
      el.value = option.value;
    } else if (el.matches("input, textarea")) el.value = text;
    else {
      getSelection().selectAllChildren(el);
      document.execCommand("insertText", false, text);
      return true;
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function enter({ number }) {
    const el = find(number);
    if (!el) return false;
    const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    const proceed = el.dispatchEvent(new KeyboardEvent("keydown", init)) && el.dispatchEvent(new KeyboardEvent("keypress", init));
    if (proceed && el.form && !el.matches("textarea")) {
      const submit = [...el.form.elements].find((n) => n.matches("button:not([type]), [type=submit], [type=image]"));
      if (submit) submit.click();
      else el.form.requestSubmit();
    }
    el.dispatchEvent(new KeyboardEvent("keyup", init));
    return true;
  }

  /** 書き換わりが落ち着くまで待つ。 */
  const quiet = () => new Promise((resolve) => {
    let timer = setTimeout(done, 400);
    const limit = setTimeout(done, 3000);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(done, 400);
    });
    observer.observe(document, { childList: true, subtree: true, characterData: true });
    function done() {
      clearTimeout(timer);
      clearTimeout(limit);
      observer.disconnect();
      resolve(true);
    }
  });

  const bottom = () => { scrollTo({ top: document.documentElement.scrollHeight }); };

  return { read, inspect, mark, click, type, enter, quiet, bottom };
}

/** ページの中で method を呼び出すための文章。 */
export const pageCall = (method, args = {}) => `(globalThis.__localChatAgent ??= (${createAgent})())[${JSON.stringify(method)}](${JSON.stringify(args)})`;
