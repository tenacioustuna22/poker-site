-- The kill switch. If a hand ever fails to conserve chips, the engine has a bug
-- that can mint or burn money, and the only safe move is to stop dealing until
-- a human has looked. A row here outlives the process, so a restart cannot
-- quietly resume play — the repair command is the only way back.
CREATE TABLE IF NOT EXISTS system_state (
  id        BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  halted_at TIMESTAMPTZ,
  reason    TEXT
);

INSERT INTO system_state (id, halted_at, reason)
VALUES (true, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

-- Every code path already refuses to overdraw a wallet, but nothing stopped the
-- database from storing a negative one if a future path forgot. table_seats.chips
-- has had this floor since the baseline; token_balance never did.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_token_balance_nonneg;
ALTER TABLE users ADD CONSTRAINT users_token_balance_nonneg CHECK (token_balance >= 0);
