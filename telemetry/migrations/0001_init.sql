-- Anonymous usage reports from MikroTik Manager installs that opted in.
-- Nothing here identifies a person or a network: the install id is a random
-- UUID the install made when the setting was turned on. No IP address is
-- stored anywhere.

-- One row per install, updated on every check-in.
CREATE TABLE installs (
  install_id TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL,      -- ISO 8601, first check-in
  last_seen  TEXT NOT NULL,      -- ISO 8601, latest check-in: what's stale
  version    TEXT NOT NULL,
  devices    INTEGER NOT NULL,
  sites      INTEGER NOT NULL,
  clients    INTEGER NOT NULL,
  reports    INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX installs_last_seen ON installs (last_seen);

-- One row per install per day (the day's latest report), for growth over time.
CREATE TABLE reports (
  install_id TEXT NOT NULL,
  day        TEXT NOT NULL,      -- YYYY-MM-DD, UTC
  version    TEXT NOT NULL,
  devices    INTEGER NOT NULL,
  sites      INTEGER NOT NULL,
  clients    INTEGER NOT NULL,
  PRIMARY KEY (install_id, day)
);
CREATE INDEX reports_day ON reports (day);
