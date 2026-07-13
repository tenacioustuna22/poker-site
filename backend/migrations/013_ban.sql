-- A timestamp, not a flag: knowing *when* someone lost access is worth having,
-- and NULL reads perfectly well as "not banned".
--
-- A ban never touches token_balance. The host still owes a banned player their
-- tokens and must be able to settle up, so the money is frozen where it sits.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ;
