# visitor-counter

Count distinct people across all your sites, with no cookies, no script in the page and no stored
IP address. A Cloudflare Worker and one D1 table, on the free plan.

Cloudflare's own "uniques" are per zone and per day, so adding them up counts one person once per
site per day. This counts each person once across every site in a 30-day period.

## How it works

A Worker route on each zone sees every request. The origin answers first, and the response goes
back untouched. Then, for a page view (a `GET` that returned an HTML page with a status under
300), the Worker writes one row to D1. Logging runs after the response and can never change or
delay it. If D1 is down, the page is still served.

The visitor id is `HMAC-SHA256(HASH_KEY, period | IP | User-Agent)`, with a 30-day period:

- the same person gets the same id on every site in that period, so `COUNT(DISTINCT visitor)` is
  a cross-site count;
- without the secret key an id cannot be turned back into an IP, which a plain hash of the same
  inputs could be;
- the raw IP is never stored, and ids change every period.

Each row also keeps the host, path, status, country, Cloudflare colo, and whether the user agent
looks like a browser, a bot or a script. Rows are kept for 90 days.

## Set up

Your sites must be proxied by Cloudflare (orange cloud) for a Worker route to see them.

1. Create the database and its table:

   ```sh
   wrangler d1 create visitor-counter
   wrangler d1 execute visitor-counter --remote --file schema.sql
   ```

2. Copy `wrangler.toml.example` to `wrangler.toml`. Add the database id and one route per site
   (`example.com/*`), plus `example.com/__visitor-stats*` on the site you will read the numbers from.
3. Set the two secrets. The stats token must be at least 16 characters:

   ```sh
   wrangler secret put HASH_KEY
   wrangler secret put STATS_TOKEN
   ```

4. `wrangler deploy`.

Each page view is one row written to D1. Check your plan's D1 write limits against your traffic.

## Read the numbers

```sh
curl -s -H "authorization: Bearer $STATS_TOKEN" "https://example.com/__visitor-stats?days=30"
```

| Parameter | Meaning |
| --- | --- |
| `days` | The window, 1 to 90. Default 7 |
| `zone` | One site's host name. Default: all sites |

The answer:

```json
{
  "window_days": 30,
  "zone": "all",
  "totals": { "uniques": 0, "human_uniques": 0, "page_views": 0, "human_page_views": 0 },
  "by_zone": [{ "zone": "example.com", "uniques": 0, "human_uniques": 0, "page_views": 0 }],
  "by_country": [{ "country": "US", "human_uniques": 0 }],
  "sessions": { "sessions": 0, "avg_duration_ms": 0, "avg_pages": 0 }
}
```

`human_*` counts browsers only, not bots or scripts. A session ends after 30 minutes without a
page view. A missing, wrong or short token, or a token in the URL instead of the header, gets a
plain 404, as if the path did not exist.

## Develop

```sh
node --test
```

The tests run the Worker in Node 22.5 or later, with its SQL against `node:sqlite` standing in
for D1, so the stats queries are checked, not only the JavaScript.

## Status

`0.0.1-alpha`. In daily use; the stats response may still gain fields before 0.1.0. See
`CHANGELOG.md`.

This repository is exported from an upstream monorepo. See `CONTRIBUTING.md` for how pull
requests are handled, and `SECURITY.md` to report a vulnerability.
