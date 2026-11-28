ALTER TABLE employees ADD COLUMN holiday_days REAL;
UPDATE employees SET holiday_days = (SELECT p.holidays FROM perf_people p WHERE p.account_id = employees.account_id) WHERE holiday_days IS NULL AND account_id IN (SELECT account_id FROM perf_people WHERE holidays IS NOT NULL);
