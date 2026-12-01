// The Worker, run in Node. Its SQL runs against node:sqlite through a small stand-in for the D1
// binding, so the stats queries are checked, not only the JavaScript.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker, { visitorId, classifyUa, isPageView, stats, purge, KEEP_DAYS } from '../worker.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 't'.repeat(24);

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'));
  const prepare = (sql) => {
    let args = [];
    const st = { bind: (...a) => ((args = a), st), run: async () => db.prepare(sql).run(...args), first: async () => ({ ...db.prepare(sql).get(...args) }), all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }) };
    return st;
  };
  return { prepare, db };
}

const env = (over = {}) => ({ DB: d1(), HASH_KEY: 'k'.repeat(32), STATS_TOKEN: TOKEN, ...over });
const ctx = () => {
  const jobs = [];
  return { waitUntil: (p) => jobs.push(p), done: () => Promise.all(jobs) };
};
const html = (status = 200, type = 'text/html; charset=utf-8') => new Response('<p>hi</p>', { status, headers: { 'content-type': type } });
const req = (url, { ip = '203.0.113.7', ua = 'Mozilla/5.0 Firefox/140', method = 'GET', auth } = {}) => new Request(url, { method, headers: { 'cf-connecting-ip': ip, 'user-agent': ua, ...(auth ? { authorization: auth } : {}) } });

// One request through the Worker, with the origin answering `response`.
async function visit(e, url, opts, response = html()) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => response.clone();
  try {
    const c = ctx();
    const res = await worker.fetch(req(url, opts), e, c);
    await c.done();
    return res;
  } finally {
    globalThis.fetch = real;
  }
}

test('the visitor id needs the secret key and rotates with the period; no raw IP is stored', async () => {
  const t = Date.UTC(2026, 10, 30);
  const a = await visitorId('key-one', t, '203.0.113.7', 'UA');
  assert.equal(a, await visitorId('key-one', t, '203.0.113.7', 'UA'), 'stable within a period');
  assert.notEqual(a, await visitorId('key-two', t, '203.0.113.7', 'UA'));
  assert.notEqual(a, await visitorId('key-one', t + 31 * 86400000, '203.0.113.7', 'UA'));
  const e = env();
  await visit(e, 'https://example.com/');
  const row = e.DB.db.prepare('SELECT * FROM hits').get();
  assert.ok(!JSON.stringify(row).includes('203.0.113.7'));
  assert.match(row.visitor_hash, /^[0-9a-f]{64}$/);
});

test('one visitor counts once across sites; assets, redirects, errors and HEAD are not page views', async () => {
  const e = env();
  await visit(e, 'https://example.com/');
  await visit(e, 'https://example.org/');
  await visit(e, 'https://example.com/site.css', {}, html(200, 'text/css'));
  await visit(e, 'https://example.com/old', {}, new Response(null, { status: 301, headers: { location: '/' } }));
  await visit(e, 'https://example.com/missing', {}, html(404));
  await visit(e, 'https://example.com/', { method: 'HEAD' });
  await visit(e, 'https://example.com/', { ip: '198.51.100.2', ua: 'Googlebot/2.1' });
  assert.equal(e.DB.db.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 3, 'two page views and one crawler visit');
  const url = new URL('https://example.com/__visitor-stats?days=7');
  const res = await stats(req(url, { auth: `Bearer ${TOKEN}` }), e, url);
  const body = await res.json();
  assert.equal(body.totals.uniques, 2);
  assert.equal(body.totals.human_uniques, 1, 'the person who saw both sites is one visitor');
  assert.equal(body.sessions.sessions, 1);
  assert.equal(body.sessions.avg_pages, 2);
  assert.deepEqual(body.by_zone.map((z) => z.zone).sort(), ['example.com', 'example.org']);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('stats need the token in the Authorization header; a URL token, a wrong or a short one get a 404', async () => {
  const e = env();
  const url = new URL('https://example.com/__visitor-stats');
  for (const auth of [undefined, 'Bearer wrong', `Bearer ${'t'.repeat(23)}`]) assert.equal((await stats(req(url, { auth }), e, url)).status, 404);
  const inUrl = new URL(`https://example.com/__visitor-stats?token=${TOKEN}`);
  assert.equal((await stats(req(inUrl), e, inUrl)).status, 404, 'a token in the URL is ignored');
  assert.equal((await stats(req(url, { auth: 'Bearer short' }), env({ STATS_TOKEN: 'short' }), url)).status, 404, 'a weak token is refused');
});

test('logging never touches the response: a broken database or a missing key still serves the page', async () => {
  const broken = env({ DB: { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('D1 down'); } }) }) } });
  const res = await visit(broken, 'https://example.com/');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '<p>hi</p>');
  const keyless = env({ HASH_KEY: '' });
  await visit(keyless, 'https://example.com/');
  assert.equal(keyless.DB.db.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 0, 'no key, nothing logged');
});

test('rows past the retention window are purged; bots and scripts are told apart', async () => {
  const e = env();
  const now = Date.now();
  const ins = e.DB.db.prepare("INSERT INTO hits (ts, zone, host, path, visitor_hash, ua_class) VALUES (?, 'z', 'z', '/', 'h', 'browser')");
  ins.run(now - (KEEP_DAYS + 1) * 86400000);
  ins.run(now - 86400000);
  await purge(e, now);
  assert.equal(e.DB.db.prepare('SELECT COUNT(*) AS n FROM hits').get().n, 1);
  assert.equal(classifyUa('Mozilla/5.0 (compatible; bingbot/2.0)'), 'bot');
  assert.equal(classifyUa('curl/8.9'), 'script');
  assert.equal(classifyUa(''), 'none');
  assert.equal(isPageView(new Request('https://x/'), html(200, 'application/json')), false);
});

test('reading the stats purges expired rows first, and the window and zone filters apply', async () => {
  const e = env();
  e.DB.db.prepare("INSERT INTO hits (ts, zone, host, path, visitor_hash, ua_class) VALUES (?, 'z', 'z', '/', 'old', 'browser')").run(Date.now() - (KEEP_DAYS + 5) * 86400000);
  await visit(e, 'https://example.com/');
  await visit(e, 'https://example.org/', { ip: '198.51.100.9' });
  const one = new URL('https://example.com/__visitor-stats?days=90&zone=example.org');
  const body = await (await stats(req(one, { auth: `Bearer ${TOKEN}` }), e, one)).json();
  assert.equal(e.DB.db.prepare("SELECT COUNT(*) AS n FROM hits WHERE visitor_hash = 'old'").get().n, 0);
  assert.equal(body.window_days, 90);
  assert.equal(body.zone, 'example.org');
  assert.equal(body.totals.human_uniques, 1);
  const clamp = new URL('https://example.com/__visitor-stats?days=9999');
  assert.equal((await (await stats(req(clamp, { auth: `Bearer ${TOKEN}` }), e, clamp)).json()).window_days, KEEP_DAYS);
});
