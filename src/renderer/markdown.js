import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import { patchChildren } from "./patch.js";

const marked = new Marked({ gfm: true, breaks: true });

/** 枠の中が、コードではなく日本語の文章か。 */
const isProse = (code) => (code.className ? /^language-(?:text|txt|plaintext|markdown|md)$/i.test(code.className) : /[ぁ-んァ-ヶ一-龠]/.test(code.textContent));

/** 文章を、安全な要素に組み立てる。組み立てられなければ失敗する。 */
function build(html, highlight) {
  const part = document.createElement("template");
  part.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"], FORBID_ATTR: ["style", "id"] });
  const { content } = part;
  for (const link of content.querySelectorAll("a")) link.target = "_blank";
  for (const code of content.querySelectorAll("pre > code")) {
    // 貼り付け用の文は、横に長くならないよう折り返し、色も付けない
    if (isProse(code)) code.parentElement.className = "prose";
    else if (highlight) hljs.highlightElement(code);
    const button = document.createElement("button");
    button.className = "copy";
    button.textContent = "コピー";
    code.parentElement.append(button);
  }
  return content;
}

/** 組み立てられない文章（引用の記号が何千も続くなど）は、そのまま出す。変わらない部分の要素は残すので、選んだ文字も残る。 */
export function renderMarkdown(element, text, { highlight = true } = {}) {
  written.delete(element);
  let html;
  try {
    html = marked.parse(text);
  } catch {
    element.textContent = text;
    return;
  }
  patchChildren(element, [...element.childNodes], [...build(html, highlight).childNodes]);
}

const written = new WeakMap(); // 書いている途中の要素 -> { blocks: [{ raw, count }], total }

/** 書いている途中の文章を出す。前と同じ段落は組み立て直さず、変わった段落から後だけを直す。 */
export function renderGrowing(element, text) {
  let tokens;
  try {
    tokens = marked.lexer(text);
  } catch {
    written.delete(element);
    element.textContent = text;
    return;
  }
  const before = written.get(element);
  const blocks = before && before.total === element.childNodes.length && before.first === element.firstChild ? before.blocks : [];
  let same = 0;
  while (same < blocks.length && same < tokens.length && blocks[same].raw === tokens[same].raw) same++;
  const kept = blocks.slice(0, same);
  const next = [];
  try {
    for (const token of tokens.slice(same)) {
      const nodes = [...build(marked.parser([token]), false).childNodes];
      next.push(...nodes);
      kept.push({ raw: token.raw, count: nodes.length });
    }
  } catch {
    written.delete(element);
    element.textContent = text;
    return;
  }
  const from = kept.slice(0, same).reduce((sum, { count }) => sum + count, 0);
  patchChildren(element, [...element.childNodes].slice(from), next);
  written.set(element, { blocks: kept, total: element.childNodes.length, first: element.firstChild });
}

/** 文章の中のコードの「コピー」。要素を直しながら使うので、ボタンごとではなく、まとめて受け取る。 */
document.addEventListener("click", ({ target }) => {
  if (target.matches?.("pre > button.copy")) copyText(target.parentElement.querySelector("code").textContent.replace(/\n$/, ""), target);
});

export async function copyText(text, button) {
  await navigator.clipboard.writeText(text);
  const label = button.textContent;
  button.textContent = "コピーしました";
  setTimeout(() => { button.textContent = label; }, 1200);
}
