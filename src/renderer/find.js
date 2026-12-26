// 会話の中の検索。文字の色付けは CSS Custom Highlight API で行い、画面の要素は書き換えない。

/** 探す対象にしない部分。ボタンや見出しなど、会話の文章ではないもの。 */
const SKIP = "button, summary, dt, dd:not(.words), .actions, .speaker, .making, .merged > p, .note";
const BLOCK = "p, li, pre, td, th, h1, h2, h3, h4, h5, h6, blockquote, div, dd, .chip, .sources a";

const folded = new Map();
function foldChar(char) {
  let value = folded.get(char);
  if (value === undefined) folded.set(char, value = char.normalize("NFKD").toLowerCase());
  return value;
}

/** 大文字と小文字、全角と半角の違いをなくす。at は、直した文字ごとの元の位置。半角の濁点は1文字なので、濁点は分けたまま比べる。 */
export function fold(text) {
  let result = "";
  const at = [];
  let index = 0;
  for (const char of text) {
    const value = foldChar(char);
    result += value;
    for (let i = 0; i < value.length; i++) at.push(index);
    index += char.length;
  }
  at.push(index);
  return { text: result, at };
}

/** text の中で query に合う場所。[始まり, 終わり] の配列。 */
export function findRanges(text, query) {
  const wanted = fold(query).text;
  if (!wanted) return [];
  const source = fold(text);
  const ranges = [];
  for (let from = 0; ;) {
    const start = source.text.indexOf(wanted, from);
    if (start < 0) return ranges;
    const end = start + wanted.length;
    // 「か」で「が」の一部に合わせない。1文字が複数に分かれる文字（㌔など）の途中でも切らない
    const partial = /^\p{M}/u.test(source.text.slice(end)) || source.at[end] === source.at[end - 1] || (start > 0 && source.at[start] === source.at[start - 1]);
    if (!partial) ranges.push([source.at[start], source.at[end]]);
    from = partial ? start + 1 : end;
  }
}

/** box の中の、続けて読む文章ごとの、文字の要素の並び。閉じた「作った条件」などにあり、すでに出てきた文と同じものは除く。 */
function* textBlocks(box) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (node) => (
    node.nodeType === Node.ELEMENT_NODE && (node.matches(SKIP) || node.hidden) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
  const seen = new Set();
  let block = null;
  let nodes = [];
  const finish = function* () {
    if (!nodes.length) return;
    const text = nodes.map((node) => node.data).join("");
    const repeated = seen.has(text) && block.closest("details:not([open])");
    seen.add(text);
    if (!repeated && text.trim()) yield { text, nodes };
    nodes = [];
  };
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement.closest(BLOCK) ?? box;
      if (parent !== block) yield* finish();
      block = parent;
      nodes.push(node);
    } else if (node.matches("textarea")) {
      yield* finish();
      seen.add(node.value);
      yield { text: node.value, area: node };
    } else if (node.matches("br")) yield* finish();
  }
  yield* finish();
}

function toRange(nodes, [start, end]) {
  const range = document.createRange();
  let offset = 0;
  let begun = false;
  for (const node of nodes) {
    const next = offset + node.length;
    if (!begun && start < next) {
      range.setStart(node, start - offset);
      begun = true;
    }
    if (end <= next) {
      range.setEnd(node, end - offset);
      break;
    }
    offset = next;
  }
  return range;
}

/** 一致した場所。文章は { range }、直せる欄は { area, start, end }。 */
function collect(box, query) {
  if (!query) return [];
  const found = [];
  for (const { text, nodes, area } of textBlocks(box)) {
    for (const [start, end] of findRanges(text, query)) found.push(area ? { area, start, end } : { range: toRange(nodes, [start, end]) });
  }
  return found;
}

const elementOf = ({ range, area }) => area ?? range.startContainer.parentElement;
const rectOf = ({ range, area }) => (area ?? range).getBoundingClientRect();

/** 検索欄（入力、件数、前へ、次へ、閉じる）の動き。会話とブラウザのページで共用する。 */
export function bindFindBar(bar, { search, move, close }) {
  const input = bar.querySelector("input");
  const count = bar.querySelector("output");
  const [previous, next, end] = bar.querySelectorAll("button");
  input.oninput = () => search(input.value);
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const step = { Enter: event.shiftKey ? -1 : 1, ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    move(step);
  };
  previous.onclick = () => move(-1);
  next.onclick = () => move(1);
  end.onclick = close;
  return {
    input,
    open() {
      bar.hidden = false;
      input.focus();
      input.select();
    },
    show(current, total) {
      count.textContent = input.value ? (total ? `${current} / ${total}` : "0件") : "";
      previous.disabled = next.disabled = !total;
    },
  };
}

/** 会話の中の検索。box は会話の欄、onClose は、本人が閉じた後の処理。 */
export function createFinder(box, bar, onClose) {
  let found = [];
  let current = -1;
  let timer = null;
  const controls = bindFindBar(bar, { search: () => refresh(true), move: (step) => move(step), close: () => dismiss() });
  const observer = new MutationObserver(() => { timer ??= setTimeout(() => refresh(false), 200); });

  function paint() {
    const ranges = found.flatMap(({ range }) => range ?? []);
    const now = found[current];
    CSS.highlights.set("find", new Highlight(...ranges));
    CSS.highlights.set("find-current", Object.assign(new Highlight(...(now?.range ? [now.range] : [])), { priority: 1 }));
    const areas = new Set(found.map(({ area }) => area));
    for (const area of box.querySelectorAll("textarea")) {
      area.classList.toggle("found", areas.has(area));
      area.classList.toggle("found-current", area === now?.area);
    }
    controls.show(current + 1, found.length);
  }

  /** 今の場所が見えるように動かす。閉じた「作った条件」などの中なら開く。 */
  function reveal() {
    const now = found[current];
    if (!now) return;
    for (let details = elementOf(now).closest("details:not([open])"); details; details = details.parentElement.closest("details:not([open])")) details.open = true;
    now.area?.setSelectionRange(now.start, now.end);
    const frame = box.getBoundingClientRect();
    const rect = rectOf(now);
    if (rect.top < frame.top + 60 || rect.bottom > frame.bottom - 20) box.scrollTop += rect.top + rect.height / 2 - (frame.top + frame.height / 2);
    const wide = elementOf(now).closest("pre, table");
    if (!wide) return;
    const view = wide.getBoundingClientRect();
    if (rect.left < view.left || rect.right > view.right) wide.scrollLeft += rect.left - view.left - view.width / 3;
  }

  /** again は、探す言葉を変えたとき。今見ている位置から下で、最初に合う場所へ移る。それ以外は、今の場所を保つ。 */
  function refresh(again) {
    clearTimeout(timer);
    timer = null;
    found = collect(box, controls.input.value);
    if (again) {
      const { top } = box.getBoundingClientRect();
      const below = found.findIndex((item) => rectOf(item).height > 0 && rectOf(item).bottom > top);
      current = below < 0 ? found.length - 1 : below;
    } else current = Math.min(Math.max(current, 0), found.length - 1);
    paint();
    if (again) reveal();
  }

  function move(step) {
    if (timer !== null) refresh(false);
    if (!found.length) return;
    current = (current + step + found.length) % found.length;
    paint();
    reveal();
  }

  function open() {
    const opened = bar.hidden;
    controls.open();
    if (!opened) return;
    observer.observe(box, { childList: true, characterData: true, subtree: true });
    box.addEventListener("input", onEdit);
    refresh(true);
  }

  const onEdit = () => refresh(false);

  /** 閉じていたら false。 */
  function close() {
    if (bar.hidden) return false;
    observer.disconnect();
    box.removeEventListener("input", onEdit);
    clearTimeout(timer);
    timer = null;
    found = [];
    current = -1;
    paint();
    bar.hidden = true;
    return true;
  }

  /** 本人が閉じる。 */
  function dismiss() {
    const closed = close();
    if (closed) onClose();
    return closed;
  }

  return { open, close, dismiss };
}
