ALTER TABLE employees ADD COLUMN perf_factor_week REAL;
ALTER TABLE xp_ledger ADD COLUMN perf_factor REAL;
CREATE TABLE IF NOT EXISTS perf_factors (account_id TEXT NOT NULL, week_start TEXT NOT NULL, factor REAL NOT NULL, raw REAL, earned REAL, paid REAL, hours REAL, jobs INTEGER, applied INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account_id, week_start));
