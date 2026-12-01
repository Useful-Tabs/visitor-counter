// visitor-counter: distinct visitors across several sites, with no cookies and no client-side
// script. Deployed as a route on each zone; for each page view it records one row in D1 and
// passes the request to the origin untouched. Setup: README.md.
//
// The visitor id is HMAC-SHA256(HASH_KEY, period | IP | User-Agent). The same person gets the same
// id on every zone within a 30-day period, so COUNT(DISTINCT visitor) is a cross-domain count.
// HASH_KEY is a Worker secret: without it an id cannot be turned back into an IP, which a plain
// SHA-256 of the same inputs could be (every IPv4 address times a common user agent is a small
// enough space to try). The raw IP is never stored.
//
// Bindings: DB (D1, schema.sql), HASH_KEY and STATS_TOKEN (secrets). Rows past KEEP_DAYS are
// purged when the stats are read and on about one page view in PURGE_ONE_IN (the free plan's five
// cron triggers are already used by other Workers).

export const PERIOD_DAYS = 30;
export const KEEP_DAYS = 90; // the stats endpoint reads at most 90 days; older rows are deleted
export const PURGE_ONE_IN = 500;
const SESSION_GAP_MS = 30 * 60 * 1000;
const STATS_PATH = '/__visitor-stats';
const enc = new TextEncoder();

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function visitorId(key, ts, ip, ua) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(`${Math.floor(ts / (PERIOD_DAYS * 86400000))}|${ip}|${ua}`)));
}

export function classifyUa(ua) {
  const s = String(ua ?? '').toLowerCase();
  if (!s) return 'none';
  if (/bot|crawler|spider|crawling|slurp|bingpreview|headless|facebookexternalhit|lighthouse|pingdom|uptime/.test(s)) return 'bot';
  if (/curl|wget|python-requests|go-http-client|okhttp|axios|node-fetch|libwww|undici/.test(s)) return 'script';
  return 'browser';
}

// A page view: a GET that came back as an HTML page. Stylesheets, fonts, images, scripts and
// redirects are not page views, and counting them would inflate hits and burn D1 writes.
export const isPageView = (request, response) => request.method === 'GET' && response.status < 300 && /^text\/html\b/i.test(response.headers.get('content-type') ?? '');

async function logHit(env, request, url, status, ts = Date.now()) {
  const ua = request.headers.get('user-agent') ?? '';
  const id = await visitorId(env.HASH_KEY, ts, request.headers.get('cf-connecting-ip') ?? '', ua);
  const cf = request.cf ?? {};
  await env.DB.prepare('INSERT INTO hits (ts, zone, host, path, visitor_hash, country, colo, status, ua_class) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ts, url.hostname, url.hostname, url.pathname.slice(0, 512), id, cf.country ?? '', cf.colo ?? '', status, classifyUa(ua))
    .run();
}

// The token comes in the Authorization header, never the URL (a URL lands in history and logs),
// and is compared in constant time. Anything else is a plain 404, as if the path did not exist.
async function authorised(request, env) {
  const want = String(env.STATS_TOKEN ?? '');
  const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (want.length < 16 || !got) return false;
  const [a, b] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(want)), crypto.subtle.digest('SHA-256', enc.encode(got))]);
  return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(a, b) : hex(a) === hex(b);
}

export async function stats(request, env, url, now = Date.now()) {
  if (!(await authorised(request, env))) return new Response('Not found', { status: 404 });
  await purge(env, now);
  const days = Math.min(Math.max(Number.parseInt(url.searchParams.get('days') ?? '7', 10) || 7, 1), KEEP_DAYS);
  const zone = url.searchParams.get('zone');
  const where = zone ? 'ts >= ? AND zone = ?' : 'ts >= ?';
  const args = zone ? [now - days * 86400000, zone] : [now - days * 86400000];
  const q = (sql) => env.DB.prepare(sql).bind(...args);
  const [totals, byZone, byCountry, sessions] = await Promise.all([
    q(`SELECT COUNT(DISTINCT visitor_hash) AS uniques, COUNT(DISTINCT CASE WHEN ua_class = 'browser' THEN visitor_hash END) AS human_uniques, COUNT(*) AS page_views, SUM(ua_class = 'browser') AS human_page_views FROM hits WHERE ${where}`).first(),
    q(`SELECT zone, COUNT(DISTINCT visitor_hash) AS uniques, COUNT(DISTINCT CASE WHEN ua_class = 'browser' THEN visitor_hash END) AS human_uniques, COUNT(*) AS page_views FROM hits WHERE ${where} GROUP BY zone ORDER BY human_uniques DESC`).all(),
    q(`SELECT country, COUNT(DISTINCT visitor_hash) AS human_uniques FROM hits WHERE ${where} AND ua_class = 'browser' GROUP BY country ORDER BY human_uniques DESC LIMIT 25`).all(),
    // Human visitors only; a visit ends after 30 minutes without a page view.
    q(`WITH o AS (SELECT visitor_hash, ts, CASE WHEN ts - LAG(ts) OVER (PARTITION BY visitor_hash ORDER BY ts) > ${SESSION_GAP_MS} THEN 1 ELSE 0 END AS n FROM hits WHERE ${where} AND ua_class = 'browser'),
       m AS (SELECT visitor_hash, ts, SUM(n) OVER (PARTITION BY visitor_hash ORDER BY ts) AS s FROM o)
       SELECT COUNT(*) AS sessions, AVG(d) AS avg_duration_ms, AVG(c) AS avg_pages FROM (SELECT MAX(ts) - MIN(ts) AS d, COUNT(*) AS c FROM m GROUP BY visitor_hash, s)`).first(),
  ]);
  return Response.json({ window_days: days, zone: zone || 'all', totals, by_zone: byZone.results, by_country: byCountry.results, sessions }, { headers: { 'cache-control': 'no-store' } });
}

export async function purge(env, now = Date.now()) {
  await env.DB.prepare('DELETE FROM hits WHERE ts < ?').bind(now - KEEP_DAYS * 86400000).run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === STATS_PATH) return stats(request, env, url);
    // The origin answers first; logging can never change or delay the response.
    const response = await fetch(request);
    if (env.HASH_KEY && isPageView(request, response)) {
      ctx.waitUntil(logHit(env, request, url, response.status).catch(() => {}));
      if (Math.random() * PURGE_ONE_IN < 1) ctx.waitUntil(purge(env).catch(() => {}));
    }
    return response;
  },
};
