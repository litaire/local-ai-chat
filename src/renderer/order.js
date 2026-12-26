/** 並べ替えたことのあるチャットは order の順に置く。新しいチャットなど、order にないものは元の順のまま上に出す。 */
export function sortChats(chats, order) {
  const position = new Map(order.map((id, index) => [id, index]));
  return chats.toSorted((a, b) => (position.get(a.id) ?? -1) - (position.get(b.id) ?? -1));
}

/** 同じまとまりのチャット（group、今の並び順）で、id を target の前か後ろに移したときの、新しい order を返す。 */
export function moveChatOrder({ chats, order, group, id, target, after }) {
  if (id === target) return order;
  const next = group.filter((other) => other !== id);
  next.splice(next.indexOf(target) + (after ? 1 : 0), 0, id);
  const existing = new Set(chats.map((c) => c.id));
  return [...order.filter((other) => existing.has(other) && !next.includes(other)), ...next];
}
