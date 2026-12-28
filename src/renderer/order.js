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

/** 新しい順に並んだチャットを、最後に話した日で分ける。[{ label, items }]。週は月曜から。 */
export function groupByDay(chats, now = Date.now()) {
  const daysAgo = (days) => {
    const date = new Date(now);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() - days).getTime(); // 夏時間のある地域でも、その日の0時にする
  };
  const starts = [["今日", daysAgo(0)], ["昨日", daysAgo(1)], ["今週", daysAgo((new Date(now).getDay() + 6) % 7)], ["それ以前", -Infinity]];
  const groups = Map.groupBy(chats, ({ updatedAt }) => starts.find(([, start]) => updatedAt >= start)[0]);
  return starts.filter(([label]) => groups.has(label)).map(([label]) => ({ label, items: groups.get(label) }));
}
