ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_member BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE token_transactions ADD COLUMN IF NOT EXISTS note TEXT;

CREATE TABLE IF NOT EXISTS invite_codes (
  code       TEXT PRIMARY KEY,
  created_by INTEGER NOT NULL REFERENCES users(id),
  used_by    INTEGER REFERENCES users(id),
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Anyone whose subscription was active keeps access as a member.
UPDATE users SET is_member = true WHERE sub_period_end > now();

-- The self-serve economy is gone: billing columns and the simulated gateway.
ALTER TABLE users DROP COLUMN IF EXISTS sub_plan;
ALTER TABLE users DROP COLUMN IF EXISTS sub_period_end;
ALTER TABLE users DROP COLUMN IF EXISTS sub_trial_ends_at;
ALTER TABLE users DROP COLUMN IF EXISTS sub_auto_renew;
DROP TABLE IF EXISTS crypto_transfers;
