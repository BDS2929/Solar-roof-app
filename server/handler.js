// Forwards the app's roof readings to Google with the secret key, within the monthly limit.
// env.SOLAR_KEY: the Google API key (a secret). env.USAGE: the counter (see worker.js).

const GOOGLE = 'https://solar.googleapis.com/v1/buildingInsights:findClosest';
const ALLOWED = ['location.latitude', 'location.longitude', 'requiredQuality', 'experiments'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export async function handle(request, env, now = Date.now()) {
  const url = new URL(request.url);
  const counter = env.USAGE.get(env.USAGE.idFromName('global'));
  if (url.pathname === '/' || url.pathname === '/usage') {
    // How much of this month's allowance is used (no personal data).
    return json(Object.assign({ service: 'My Solar Project' }, await counter.usage(now)));
  }
  if (url.pathname !== '/v1/buildingInsights:findClosest' || request.method !== 'GET') {
    return json({ error: { code: 404, message: 'Not found' } }, 404);
  }
  if (!env.SOLAR_KEY) return json({ error: { code: 500, message: 'The server has no Google key yet.' } }, 500);
  const q = new URLSearchParams();
  ALLOWED.forEach((k) => { const v = url.searchParams.get(k); if (v != null) q.set(k, v); });
  const lat = +q.get('location.latitude'), lng = +q.get('location.longitude');
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return json({ error: { code: 400, message: 'A latitude and longitude are needed.' } }, 400);
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const r = await counter.reserve(ip, now);
  if (!r.ok) {
    return json({ error: { code: 429, status: 'LIMIT_REACHED', reason: r.reason, resetsOn: r.resetsOn,
      message: r.reason === 'month' ? 'Temporary limit reached: this month\'s Google roof readings have been used.' : 'Temporary limit reached for today.' } }, 429);
  }
  q.set('key', env.SOLAR_KEY);
  let g;
  try {
    g = await fetch(GOOGLE + '?' + q.toString(), { headers: { accept: 'application/json' } });
  } catch (e) {
    await counter.refund(now);
    return json({ error: { code: 502, message: 'Could not reach Google.' } }, 502);
  }
  if (g.status !== 200) await counter.refund(now); // only successful readings are billed by Google
  return new Response(await g.text(), { status: g.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
