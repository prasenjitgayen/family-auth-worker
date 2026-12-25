-- OneStop Family Hub - Initial Cloudflare D1 Schema
-- All domain tables are strictly partitioned by family_id.

PRAGMA foreign_keys = ON;

-- ============================================================================
-- 1. AUTHENTICATION, FAMILIES & INVITES
-- ============================================================================

CREATE TABLE IF NOT EXISTS families (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  currency_code TEXT NOT NULL DEFAULT 'INR',
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  family_id     TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  full_name     TEXT NOT NULL,
  mobile_number TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('ADMIN', 'MEMBER')),
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_family_id ON users(family_id);
CREATE INDEX IF NOT EXISTS idx_users_mobile_number ON users(mobile_number);

CREATE TABLE IF NOT EXISTS family_invites (
  id            TEXT PRIMARY KEY,
  family_id     TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  mobile_number TEXT NOT NULL,
  invitee_name  TEXT,
  invite_code   TEXT NOT NULL,
  invited_by    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
  expires_at    TEXT NOT NULL,
  accepted_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_family_invites_family_status ON family_invites(family_id, status);
CREATE INDEX IF NOT EXISTS idx_family_invites_mobile_status ON family_invites(mobile_number, status);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id  TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- ============================================================================
-- 2. FINANCIAL INFORMATION
-- ============================================================================

CREATE TABLE IF NOT EXISTS monthly_budgets (
  id             TEXT PRIMARY KEY,
  family_id      TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  month          TEXT NOT NULL, -- YYYY-MM
  category       TEXT NOT NULL,
  planned_amount REAL NOT NULL CHECK (planned_amount >= 0),
  notes          TEXT,
  updated_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (family_id, month, category)
);

CREATE INDEX IF NOT EXISTS idx_monthly_budgets_family_month ON monthly_budgets(family_id, month);

CREATE TABLE IF NOT EXISTS expenses (
  id           TEXT PRIMARY KEY,
  family_id    TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  month        TEXT NOT NULL, -- YYYY-MM derived from expense_date
  category     TEXT NOT NULL,
  title        TEXT NOT NULL,
  amount       REAL NOT NULL CHECK (amount >= 0),
  expense_date TEXT NOT NULL, -- YYYY-MM-DD
  payment_mode TEXT,
  notes        TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_expenses_family_month ON expenses(family_id, month);
CREATE INDEX IF NOT EXISTS idx_expenses_family_date ON expenses(family_id, expense_date DESC);

CREATE TABLE IF NOT EXISTS loans (
  id               TEXT PRIMARY KEY,
  family_id        TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  lender           TEXT NOT NULL,
  loan_type        TEXT,
  principal_amount REAL CHECK (principal_amount IS NULL OR principal_amount >= 0),
  emi_amount       REAL NOT NULL CHECK (emi_amount >= 0),
  current_due      REAL NOT NULL CHECK (current_due >= 0),
  interest_rate    REAL NOT NULL CHECK (interest_rate >= 0),
  emi_due_day      INTEGER CHECK (emi_due_day IS NULL OR (emi_due_day >= 1 AND emi_due_day <= 31)),
  start_date       TEXT,
  end_date         TEXT,
  notes            TEXT,
  created_by       TEXT NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_loans_family_id ON loans(family_id);

CREATE TABLE IF NOT EXISTS insurances (
  id                  TEXT PRIMARY KEY,
  family_id           TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,
  policy_name         TEXT NOT NULL,
  policy_number       TEXT,
  policy_type         TEXT,
  insured_member_name TEXT,
  renewal_date        TEXT NOT NULL, -- YYYY-MM-DD
  premium_amount      REAL NOT NULL CHECK (premium_amount >= 0),
  premium_frequency   TEXT NOT NULL DEFAULT 'YEARLY' CHECK (premium_frequency IN ('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'ONE_TIME')),
  coverage_amount     REAL NOT NULL CHECK (coverage_amount >= 0),
  notes               TEXT,
  created_by          TEXT NOT NULL REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_insurances_family_renewal ON insurances(family_id, renewal_date ASC);

CREATE TABLE IF NOT EXISTS investments (
  id                   TEXT PRIMARY KEY,
  family_id            TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  investment_type      TEXT NOT NULL CHECK (investment_type IN ('FD', 'MUTUAL_FUND', 'STOCKS', 'PPF', 'GOLD', 'NPS', 'REAL_ESTATE', 'BONDS', 'OTHER')),
  institution          TEXT,
  account_or_folio_no  TEXT,
  invested_amount      REAL NOT NULL CHECK (invested_amount >= 0),
  current_value        REAL CHECK (current_value IS NULL OR current_value >= 0),
  expected_return_rate REAL,
  start_date           TEXT,
  maturity_date        TEXT,
  is_sip               INTEGER NOT NULL DEFAULT 0 CHECK (is_sip IN (0, 1)),
  sip_amount           REAL CHECK (sip_amount IS NULL OR sip_amount >= 0),
  sip_frequency        TEXT CHECK (sip_frequency IS NULL OR sip_frequency IN ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY')),
  owner_name           TEXT,
  notes                TEXT,
  created_by           TEXT NOT NULL REFERENCES users(id),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_investments_family_type ON investments(family_id, investment_type);

-- ============================================================================
-- 3. MONTHLY GROCERY LIST
-- ============================================================================

CREATE TABLE IF NOT EXISTS grocery_master_items (
  id               TEXT PRIMARY KEY,
  family_id        TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  category         TEXT NOT NULL DEFAULT 'General',
  default_quantity REAL NOT NULL DEFAULT 1 CHECK (default_quantity > 0),
  default_unit     TEXT NOT NULL DEFAULT 'pcs',
  created_by       TEXT NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (family_id, name COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS idx_grocery_master_family ON grocery_master_items(family_id, category, name);

CREATE TABLE IF NOT EXISTS grocery_requirements (
  id               TEXT PRIMARY KEY,
  family_id        TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  master_item_id   TEXT REFERENCES grocery_master_items(id) ON DELETE SET NULL,
  item_name        TEXT NOT NULL,
  category         TEXT NOT NULL DEFAULT 'General',
  quantity         REAL NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit             TEXT NOT NULL DEFAULT 'pcs',
  month            TEXT NOT NULL, -- YYYY-MM
  status           TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE')),
  added_by_user_id TEXT NOT NULL REFERENCES users(id),
  added_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  done_by_user_id  TEXT REFERENCES users(id),
  done_at          TEXT,
  notes            TEXT,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_grocery_req_family_month_status ON grocery_requirements(family_id, month, status);

-- ============================================================================
-- 4. FAMILY MEMBER HEALTH RECORD & FEVER MANAGER
-- ============================================================================

CREATE TABLE IF NOT EXISTS health_profiles (
  id             TEXT PRIMARY KEY,
  family_id      TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  linked_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  member_name    TEXT NOT NULL,
  relation       TEXT,
  date_of_birth  TEXT, -- YYYY-MM-DD
  blood_group    TEXT,
  allergies      TEXT,
  notes          TEXT,
  created_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_health_profiles_family ON health_profiles(family_id);

CREATE TABLE IF NOT EXISTS health_measurements (
  id                  TEXT PRIMARY KEY,
  family_id           TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  profile_id          TEXT NOT NULL REFERENCES health_profiles(id) ON DELETE CASCADE,
  height_cm           REAL CHECK (height_cm IS NULL OR height_cm > 0),
  weight_kg           REAL CHECK (weight_kg IS NULL OR weight_kg > 0),
  recorded_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  recorded_by_user_id TEXT NOT NULL REFERENCES users(id),
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_health_measurements_profile ON health_measurements(family_id, profile_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS fever_logs (
  id                  TEXT PRIMARY KEY,
  family_id           TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  profile_id          TEXT NOT NULL REFERENCES health_profiles(id) ON DELETE CASCADE,
  temperature         REAL NOT NULL CHECK (temperature > 0),
  temperature_unit    TEXT NOT NULL DEFAULT 'F' CHECK (temperature_unit IN ('F', 'C')),
  medicine_given      TEXT,
  dosage              TEXT,
  symptoms            TEXT,
  recorded_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  recorded_by_user_id TEXT NOT NULL REFERENCES users(id),
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_fever_logs_profile ON fever_logs(family_id, profile_id, recorded_at DESC);

-- ============================================================================
-- 5. TOUR EXPENSE DETAILS (MULTI-PAYER SUPPORT)
-- ============================================================================

CREATE TABLE IF NOT EXISTS tours (
  id              TEXT PRIMARY KEY,
  family_id       TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  destination     TEXT NOT NULL,
  start_date      TEXT NOT NULL, -- YYYY-MM-DD
  end_date        TEXT NOT NULL, -- YYYY-MM-DD
  mode_of_journey TEXT NOT NULL,
  notes           TEXT,
  created_by      TEXT NOT NULL REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tours_family_dates ON tours(family_id, start_date DESC);

CREATE TABLE IF NOT EXISTS tour_participants (
  id               TEXT PRIMARY KEY,
  tour_id          TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
  family_id        TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  user_id          TEXT REFERENCES users(id) ON DELETE SET NULL,
  participant_name TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tour_id, participant_name COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS idx_tour_participants_tour ON tour_participants(family_id, tour_id);

CREATE TABLE IF NOT EXISTS tour_expenses (
  id           TEXT PRIMARY KEY,
  tour_id      TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
  family_id    TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  item         TEXT NOT NULL,
  total_amount REAL NOT NULL CHECK (total_amount > 0),
  category     TEXT,
  expense_date TEXT NOT NULL, -- YYYY-MM-DD
  notes        TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_tour_expenses_tour ON tour_expenses(family_id, tour_id, expense_date DESC);

CREATE TABLE IF NOT EXISTS tour_expense_payers (
  id             TEXT PRIMARY KEY,
  expense_id     TEXT NOT NULL REFERENCES tour_expenses(id) ON DELETE CASCADE,
  tour_id        TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
  family_id      TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES tour_participants(id) ON DELETE CASCADE,
  paid_amount    REAL NOT NULL CHECK (paid_amount > 0),
  UNIQUE (expense_id, participant_id)
);

CREATE INDEX IF NOT EXISTS idx_tour_expense_payers_expense ON tour_expense_payers(family_id, expense_id);
CREATE INDEX IF NOT EXISTS idx_tour_expense_payers_tour ON tour_expense_payers(family_id, tour_id);
