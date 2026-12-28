// 画面の要素を、変わったところだけ直す。選んだ文字やスクロールの位置を残すため。

/** parent の中の before（続いて並ぶ要素）を、after と同じ内容にする。 */
export function patchChildren(parent, before, after) {
  const end = before.at(-1)?.nextSibling ?? null;
  after.forEach((next, index) => {
    const node = before[index];
    if (!node) parent.insertBefore(next, end);
    else patchNode(node, next);
  });
  for (const node of before.slice(after.length)) node.remove();
}

function patchNode(node, next) {
  if (node.isEqualNode(next)) return;
  if (node.nodeType === Node.TEXT_NODE && next.nodeType === Node.TEXT_NODE) {
    if (next.data.startsWith(node.data)) node.appendData(next.data.slice(node.data.length)); // 後ろに足すだけなら、選んだ範囲は変わらない
    else node.data = next.data;
  } else if (node.nodeType === Node.ELEMENT_NODE && node.nodeName === next.nodeName) {
    for (const { name } of [...node.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
    for (const { name, value } of next.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    patchChildren(node, [...node.childNodes], [...next.childNodes]);
  } else node.replaceWith(next);
}
