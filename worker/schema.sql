-- One person's budget: a single row of settings and a single row of data.
CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, pass TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, data TEXT, updated INTEGER);
CREATE TABLE IF NOT EXISTS attempts (who TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
-- Entries sent from the home screen widget, waiting to be added in the app
CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, amt REAL NOT NULL, cat TEXT NOT NULL, sub TEXT, at INTEGER NOT NULL);
INSERT OR IGNORE INTO budget (id, rev) VALUES (1, 0);
