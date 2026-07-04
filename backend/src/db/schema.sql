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
