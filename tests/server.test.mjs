// Run with: node --test tests/server.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { reserve, refund, monthKey, nextMonthStart, usage } from '../server/limits.js';
import { handle } from '../server/handler.js';

function memStore() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.get(k); },
    async put(k, v) { m.set(k, v); },
    async list({ prefix }) { return new Map([...m].filter(([k]) => k.startsWith(prefix))); },
    async delete(keys) { if (keys.length > 128) throw new Error('too many keys'); keys.forEach((k) => m.delete(k)); }
  };
}
function env(store, limits) {
  const counter = {
    reserve: (ip, now) => reserve(store, ip, now, limits),
    refund: (now) => refund(store, now),
    usage: (now) => usage(store, now, limits)
  };
  return { SOLAR_KEY: 'SECRET', USAGE: { idFromName: () => 'global', get: () => counter } };
}
const T = Date.UTC(2027, 1, 10, 12);   // 10 Feb 2027
const URL1 = 'https://x.workers.dev/v1/buildingInsights:findClosest?location.latitude=51.82&location.longitude=-1.29&requiredQuality=MEDIUM&key=STOLEN';
const req = (url, ip = '1.2.3.4') => new Request(url, { headers: { 'CF-Connecting-IP': ip } });

test('months follow Pacific time and roll over', () => {
  assert.strictEqual(monthKey(Date.UTC(2027, 1, 1, 7)), '2027-01');   // 1 Feb 07:00 UTC is still January in California
  assert.strictEqual(monthKey(Date.UTC(2027, 1, 1, 9)), '2027-02');
  assert.strictEqual(nextMonthStart(Date.UTC(2027, 11, 15)), '2028-01-01');
});

test('the monthly cap: readings stop at the limit and start again next month', async () => {
  const s = memStore(), limits = { monthly: 5, perIp: 1000 };
  for (let i = 0; i < 5; i++) assert.ok((await reserve(s, 'ip' + i, T, limits)).ok);
  const r = await reserve(s, 'other', T, limits);
  assert.deepStrictEqual([r.ok, r.reason, r.resetsOn], [false, 'month', '2027-03-01']);
  assert.ok((await reserve(s, 'other', Date.UTC(2027, 2, 2), limits)).ok, 'new month');
});

test('one connection cannot use them all, and old per-connection counts are cleared', async () => {
  const s = memStore(), limits = { monthly: 1000, perIp: 3 };
  for (let i = 0; i < 3; i++) assert.ok((await reserve(s, 'a', T, limits)).ok);
  assert.strictEqual((await reserve(s, 'a', T, limits)).reason, 'ip');
  assert.ok((await reserve(s, 'b', T, limits)).ok);
  for (let i = 0; i < 300; i++) await reserve(s, 'x' + i, T, limits);   // many connections in one day
  assert.ok((await reserve(s, 'a', T + 86400000, limits)).ok, 'next day');
  assert.ok(![...s.m.keys()].some((k) => k.startsWith('ip:2027-02-10')), 'yesterday\'s counts cleared');
});

test('the server adds the secret key, passes Google\'s answer back and counts it', async () => {
  const s = memStore(), seen = [];
  globalThis.fetch = async (u) => { seen.push(String(u)); return new Response('{"name":"buildings/x"}', { status: 200 }); };
  const res = await handle(req(URL1), env(s), T);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(await res.text(), '{"name":"buildings/x"}');
  assert.ok(seen[0].includes('key=SECRET') && !seen[0].includes('STOLEN'), seen[0]);
  assert.strictEqual((await usage(s, T)).used, 1);
});

test('no building found is not billed, so it is not counted', async () => {
  const s = memStore();
  globalThis.fetch = async () => new Response('{"error":{"code":404}}', { status: 404 });
  const res = await handle(req(URL1), env(s), T);
  assert.strictEqual(res.status, 404);
  assert.strictEqual((await usage(s, T)).used, 0);
});

test('at the limit the app gets "limit reached" and Google is not called', async () => {
  const s = memStore();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('{}', { status: 200 }); };
  const e = env(s, { monthly: 2, perIp: 100 });
  await handle(req(URL1), e, T); await handle(req(URL1), e, T);
  const res = await handle(req(URL1), e, T);
  assert.strictEqual(res.status, 429);
  const body = await res.json();
  assert.deepStrictEqual([body.error.status, body.error.reason, body.error.resetsOn], ['LIMIT_REACHED', 'month', '2027-03-01']);
  assert.strictEqual(calls, 2);
});

test('only the roof reading is forwarded', async () => {
  const s = memStore();
  globalThis.fetch = async () => { throw new Error('should not be called'); };
  assert.strictEqual((await handle(req('https://x.workers.dev/v1/dataLayers:get?x=1'), env(s), T)).status, 404);
  assert.strictEqual((await handle(req('https://x.workers.dev/v1/buildingInsights:findClosest?location.latitude=abc'), env(s), T)).status, 400);
  const u = await (await handle(req('https://x.workers.dev/usage'), env(s), T)).json();
  assert.deepStrictEqual([u.used, u.limit, u.month], [0, 10000, '2027-02']);
});
