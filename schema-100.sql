CREATE TABLE IF NOT EXISTS quoter_contacts (id TEXT PRIMARY KEY, email TEXT, first_name TEXT, last_name TEXT, organization TEXT, org_key TEXT, work_phone TEXT, mobile_phone TEXT, address1 TEXT, address2 TEXT, city TEXT, postcode TEXT, country TEXT, quoter_updated_at TEXT, seen_at TEXT);
CREATE INDEX IF NOT EXISTS idx_quoter_contacts_org ON quoter_contacts (org_key);
CREATE INDEX IF NOT EXISTS idx_quoter_contacts_email ON quoter_contacts (email);
