// Usage limits for Google roof readings (Solar API Building Insights), kept in one counter for the whole app.
// Google gives 10,000 free Building Insights readings a month; the cap keeps the app inside that.
// Months follow US Pacific time, like Google's billing; a per-connection daily cap stops one user using them all.

export const MONTHLY_LIMIT = 10000;
export const PER_IP_DAY = 50;

function parts(now, timeZone) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const p = {};
  f.formatToParts(new Date(now)).forEach((x) => { p[x.type] = x.value; });
  return p;
}
export function monthKey(now) { const p = parts(now, 'America/Los_Angeles'); return p.year + '-' + p.month; }
export function dayKey(now) { const p = parts(now, 'UTC'); return p.year + '-' + p.month + '-' + p.day; }
export function nextMonthStart(now) {
  const p = parts(now, 'America/Los_Angeles');
  let y = +p.year, m = +p.month + 1;
  if (m > 12) { m = 1; y++; }
  return y + '-' + String(m).padStart(2, '0') + '-01';
}
export function nextDay(now) { return dayKey(now + 86400000); }

/* store: get(key) / put(key, value) / list({ prefix }) / delete(keys), like Durable Object storage. */
export async function reserve(store, ip, now, limits = {}) {
  const monthly = limits.monthly || MONTHLY_LIMIT, perIp = limits.perIp || PER_IP_DAY;
  const mk = 'month:' + monthKey(now), today = dayKey(now), ik = 'ip:' + today + ':' + ip;
  const used = (await store.get(mk)) || 0;
  if (used >= monthly) return { ok: false, reason: 'month', used, limit: monthly, resetsOn: nextMonthStart(now) };
  const mine = (await store.get(ik)) || 0;
  if (mine >= perIp) return { ok: false, reason: 'ip', used, limit: monthly, resetsOn: nextDay(now) };
  await store.put(mk, used + 1);
  await store.put(ik, mine + 1);
  // Once a day, forget the per-connection counts of earlier days.
  if ((await store.get('pruned')) !== today) {
    const old = await store.list({ prefix: 'ip:' });
    const stale = [...old.keys()].filter((k) => !k.startsWith('ip:' + today + ':'));
    for (let i = 0; i < stale.length; i += 128) await store.delete(stale.slice(i, i + 128)); // at most 128 keys a call
    await store.put('pruned', today);
  }
  return { ok: true, used: used + 1, limit: monthly };
}

/* A reading Google didn't bill (no building found, an error): give it back to the month. */
export async function refund(store, now) {
  const mk = 'month:' + monthKey(now);
  const used = (await store.get(mk)) || 0;
  if (used > 0) await store.put(mk, used - 1);
  return used > 0 ? used - 1 : 0;
}

export async function usage(store, now, limits = {}) {
  const monthly = limits.monthly || MONTHLY_LIMIT;
  return { month: monthKey(now), used: (await store.get('month:' + monthKey(now))) || 0, limit: monthly, resetsOn: nextMonthStart(now) };
}
