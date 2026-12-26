import { Marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

const marked = new Marked({ gfm: true, breaks: true });

export function renderMarkdown(element, text, { highlight = true } = {}) {
  let html;
  try {
    html = marked.parse(text);
  } catch { // 引用の記号が何千も続くなど、組み立てられない文章は、そのまま出す
    element.textContent = text;
    return;
  }
  element.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"], FORBID_ATTR: ["style", "id"] });
  for (const link of element.querySelectorAll("a")) link.target = "_blank";
  for (const code of element.querySelectorAll("pre > code")) {
    if (highlight) hljs.highlightElement(code);
    const button = document.createElement("button");
    button.className = "copy";
    button.textContent = "コピー";
    button.onclick = () => copyText(code.textContent, button);
    code.parentElement.append(button);
  }
}

export async function copyText(text, button) {
  await navigator.clipboard.writeText(text);
  const label = button.textContent;
  button.textContent = "コピーしました";
  setTimeout(() => { button.textContent = label; }, 1200);
}
