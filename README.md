# visitor-counter

A Cloudflare Worker and D1 table that count distinct visitors across several sites over 30 days, with no cookies and no page script.

## Use

Count distinct people across all your sites, with no cookies, no script in the page and no stored IP.

A Worker route on each zone records one row per page view in D1 and passes the request to the
origin untouched. The visitor id is `HMAC-SHA256(HASH_KEY, period | IP | User-Agent)` with a
30-day period, so the same person counts once across every site in that period. Without the
secret key an id cannot be turned back into an IP.

1. `wrangler d1 create visitor-counter`, then `wrangler d1 execute visitor-counter --file schema.sql`.
2. Copy `wrangler.toml.example` to `wrangler.toml` and add your zones.
3. `wrangler secret put HASH_KEY` and `wrangler secret put STATS_TOKEN`, then `wrangler deploy`.
4. Read the numbers: `GET /__visitor-stats` with `Authorization: Bearer <STATS_TOKEN>`.

## Develop

```sh
node --test
```

This repository is exported from an upstream monorepo. See `CONTRIBUTING.md` for how pull
requests are handled, and `SECURITY.md` to report a vulnerability.
