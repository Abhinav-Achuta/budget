-- One person's budget: a single row of settings and a single row of data.
CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY CHECK (id = 1), salt TEXT NOT NULL, pass TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, data TEXT, updated INTEGER);
CREATE TABLE IF NOT EXISTS attempts (who TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
INSERT OR IGNORE INTO budget (id, rev) VALUES (1, 0);
