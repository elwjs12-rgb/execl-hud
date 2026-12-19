// 방송 통계는 hud_state JSON 안에 저장합니다. 후원 기록 초기화와 독립적입니다.
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'
});
function parts(time) {
  const p = Object.fromEntries(clock.formatToParts(new Date(time)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
function makeEntry(state, event, sig, time) {
  const applied = event.scoreApplied && Object.keys(event.scoreApplied).length ? event.scoreApplied : (event.splitAmounts || {});
  const names = new Map([...(state.streamers || []), ...(state.bjs || []), ...(event.splitParticipants || [])].map(p => [String(p.id), p.name]));
  return {
    id: String(event.id), time, amount: Math.max(0, Number(event.amount) || 0),
    sig: sig?.name || event.sigName || '',
    scores: Object.entries(applied).map(([id, amount]) => ({ id, name: names.get(id) || id, amount: Math.max(0, Number(amount) || 0) }))
  };
}
function ensure(state, now = Date.now()) {
  const day = parts(now).day;
  if (state.broadcastStats?.day === day && Array.isArray(state.broadcastStats.entries)) return state.broadcastStats;
  const first = !state.broadcastStats;
  const stats = { day, startedAt: Date.parse(day + 'T00:00:00+09:00'), imported: first, entries: [] };
  if (first) {
    const seen = new Set();
    for (const event of [...(state.alerts || []), ...(state.history || []), ...(state.queue || []), ...(state.current ? [state.current] : [])]) {
      const time = Number(event?.enqueuedAt || event?.startedAt || event?.completedAt);
      if (!event?.id || event.replay || seen.has(String(event.id)) || !Number.isFinite(time) || !time || parts(time).day !== day) continue;
      seen.add(String(event.id));
      stats.entries.push(makeEntry(state, event, null, time));
    }
  }
  state.broadcastStats = stats;
  return stats;
}
function record(state, event, sig, now = Date.now()) {
  const stats = ensure(state, now);
  if (!event.id || event.replay || stats.entries.some(e => e.id === String(event.id))) return;
  stats.entries.push(makeEntry(state, event, sig, now));
}
function update(state, event) {
  const entry = state.broadcastStats?.entries?.find(e => e.id === String(event.id));
  if (entry) entry.scores = makeEntry(state, event, null, entry.time).scores;
}
function reset(state, now = Date.now()) {
  state.broadcastStats = { day: parts(now).day, startedAt: now, imported: false, entries: [] };
  return state.broadcastStats;
}
function summary(state, now = Date.now()) {
  const stats = ensure(state, now), people = new Map(), sigs = new Map();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, amount: 0, count: 0 }));
  let total = 0;
  for (const e of stats.entries) {
    total += e.amount;
    const hour = parts(e.time).hour;
    hours[hour].amount += e.amount; hours[hour].count++;
    if (e.sig) {
      const sig = sigs.get(e.sig) || { name: e.sig, count: 0, amount: 0 };
      sig.count++; sig.amount += e.amount; sigs.set(e.sig, sig);
    }
    for (const p of e.scores) {
      const person = people.get(p.id) || { id: p.id, name: p.name, amount: 0 };
      person.amount += p.amount; people.set(p.id, person);
    }
  }
  return { day: stats.day, startedAt: stats.startedAt, imported: stats.imported, total, count: stats.entries.length,
    people: [...people.values()].sort((a,b) => b.amount-a.amount),
    sigs: [...sigs.values()].sort((a,b) => b.count-a.count || b.amount-a.amount), hours };
}
module.exports = { ensure, record, update, reset, summary };
