CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(32) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  token_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tables (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(64) NOT NULL,
  small_blind INTEGER NOT NULL,
  big_blind   INTEGER NOT NULL,
  min_buy_in  INTEGER NOT NULL,
  max_buy_in  INTEGER NOT NULL,
  max_seats   INTEGER NOT NULL DEFAULT 8,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_plan VARCHAR(10);
ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_period_end TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_trial_ends_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sub_auto_renew BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE tables ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE tables ADD COLUMN IF NOT EXISTS invite_code VARCHAR(8) UNIQUE;
ALTER TABLE tables ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id);

CREATE TABLE IF NOT EXISTS table_seats (
  table_id   INTEGER NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  seat_idx   INTEGER NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  chips      INTEGER NOT NULL CHECK (chips >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (table_id, seat_idx),
  UNIQUE (table_id, user_id)
);

CREATE TABLE IF NOT EXISTS token_transactions (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  amount     NUMERIC(14, 2) NOT NULL,
  type       VARCHAR(20) NOT NULL,
  table_id   INTEGER REFERENCES tables(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_token_transactions_user ON token_transactions (user_id, created_at);

CREATE TABLE IF NOT EXISTS crypto_transfers (
  id           SERIAL PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  direction    VARCHAR(10) NOT NULL,
  amount       NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  address      TEXT NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_crypto_transfers_user ON crypto_transfers (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS hands (
  id        SERIAL PRIMARY KEY,
  table_id  INTEGER NOT NULL REFERENCES tables(id) ON DELETE CASCADE,
  board     TEXT[] NOT NULL,
  pot       INTEGER NOT NULL,
  result    JSONB NOT NULL,
  played_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hand_players (
  hand_id     INTEGER NOT NULL REFERENCES hands(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  vpip        BOOLEAN NOT NULL,
  pfr         BOOLEAN NOT NULL,
  saw_flop    BOOLEAN NOT NULL,
  cbet_opp    BOOLEAN NOT NULL,
  cbet        BOOLEAN NOT NULL,
  showdown    BOOLEAN NOT NULL,
  won         BOOLEAN NOT NULL,
  chips_delta INTEGER NOT NULL,
  PRIMARY KEY (hand_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_hand_players_user ON hand_players (user_id);
