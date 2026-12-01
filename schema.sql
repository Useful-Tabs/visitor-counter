-- Cross-domain visitor analytics schema (D1 / SQLite)
-- Run once against the visitor_analytics database.

CREATE TABLE IF NOT EXISTS hits (
  ts            INTEGER NOT NULL,   -- epoch milliseconds; rows older than 90 days are purged daily
  zone          TEXT    NOT NULL,   -- hostname the hit landed on
  host          TEXT    NOT NULL,
  path          TEXT    NOT NULL,
  visitor_hash  TEXT    NOT NULL,   -- HMAC-SHA256(HASH_KEY, period | client_ip | user_agent)
  country       TEXT,
  colo          TEXT,
  status        INTEGER,
  ua_class      TEXT                -- browser | bot | script | none
);

CREATE INDEX IF NOT EXISTS idx_hits_ts        ON hits (ts);
CREATE INDEX IF NOT EXISTS idx_hits_hash_ts   ON hits (visitor_hash, ts);
CREATE INDEX IF NOT EXISTS idx_hits_zone_ts   ON hits (zone, ts);
