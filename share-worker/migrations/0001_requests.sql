-- Report requests from the site's "Request report" form (written by src/request.js).
CREATE TABLE requests (
  id           TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,                 -- ISO 8601, UTC
  email        TEXT NOT NULL,                 -- where to deliver the report
  tickers      TEXT NOT NULL,                 -- "ACN, MU"
  companies    TEXT NOT NULL,                 -- JSON [{ "name": ..., "ticker": ... }]
  country      TEXT,                          -- requester's country per Cloudflare
  email_status TEXT NOT NULL,                 -- pending | sent | failed | skipped
  status       TEXT NOT NULL DEFAULT 'new',   -- desk workflow: new | accepted | declined | delivered
  notes        TEXT
);
CREATE INDEX requests_created_at ON requests (created_at);
