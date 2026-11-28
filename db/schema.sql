CREATE TABLE IF NOT EXISTS ledger_events (
  event_id text PRIMARY KEY,
  terminal_id text NOT NULL,
  store_id text NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  terminal_sequence bigint NOT NULL,
  payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  signature text,
  processed_at timestamptz
);

CREATE TABLE IF NOT EXISTS processed_event_ids (
  event_id text PRIMARY KEY,
  ledger_seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE
);

CREATE TABLE IF NOT EXISTS pending_references (
  reference_type text NOT NULL,
  reference_id text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY (reference_type, reference_id)
);

CREATE TABLE IF NOT EXISTS pending_actions (
  event_id text PRIMARY KEY,
  reference_type text NOT NULL,
  reference_id text NOT NULL,
  store_id text NOT NULL,
  business_date date NOT NULL,
  amount_minor bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS store_day_totals (
  store_id text NOT NULL,
  business_date date NOT NULL,
  total_minor bigint NOT NULL DEFAULT 0,
  adjustment_minor bigint NOT NULL DEFAULT 0,
  closed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (store_id, business_date)
);

CREATE TABLE IF NOT EXISTS gift_cards (
  card_id text PRIMARY KEY,
  balance_minor bigint NOT NULL,
  version bigint NOT NULL DEFAULT 0,
  balance_hash text NOT NULL,
  offline_mode text NOT NULL DEFAULT 'lease',
  per_card_limit_minor bigint NOT NULL DEFAULT 0,
  hard_overspend_limit_minor bigint NOT NULL DEFAULT 0,
  flagged boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS reference_states (
  reference_id text PRIMARY KEY,
  store_id text NOT NULL,
  business_date date NOT NULL,
  event_type text NOT NULL,
  amount_minor bigint NOT NULL,
  voided boolean NOT NULL DEFAULT false,
  returned_minor bigint NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  account_id text PRIMARY KEY,
  earn_minor bigint NOT NULL DEFAULT 0,
  burn_minor bigint NOT NULL DEFAULT 0,
  last_negative_policy text NOT NULL DEFAULT 'allow_negative'
);

CREATE TABLE IF NOT EXISTS offline_allowances (
  allowance_id text PRIMARY KEY,
  card_id text NOT NULL REFERENCES gift_cards(card_id),
  store_id text NOT NULL,
  assigned_minor bigint NOT NULL,
  used_minor bigint NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  signing_key_id text,
  revoked boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS gift_card_redemptions (
  event_id text PRIMARY KEY,
  card_id text NOT NULL REFERENCES gift_cards(card_id),
  allowance_id text REFERENCES offline_allowances(allowance_id),
  store_id text NOT NULL,
  terminal_id text NOT NULL,
  amount_minor bigint NOT NULL,
  online boolean NOT NULL,
  signature text,
  settled boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS ledger_snapshots (
  snapshot_id text PRIMARY KEY,
  event_count bigint NOT NULL,
  totals_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  totals jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS ledger_events_store_day
  ON ledger_events(store_id, occurred_at);
CREATE INDEX IF NOT EXISTS ledger_events_type
  ON ledger_events(event_type);
CREATE INDEX IF NOT EXISTS gift_card_redemptions_card
  ON gift_card_redemptions(card_id, settled);
CREATE INDEX IF NOT EXISTS offline_allowances_card_expiry
  ON offline_allowances(card_id, expires_at) WHERE revoked=false;
