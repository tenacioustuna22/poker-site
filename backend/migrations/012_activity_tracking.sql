-- Two distinct signals: when they last signed in, and when the site last heard
-- from them at all. A player can sign in once and play for hours, so a login
-- alone says little about whether an account is still alive.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at  TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;

-- Seed from what the ledger already knows rather than starting everyone at
-- null: the last time money moved for a player is a fair stand-in for the last
-- time they were here, and it makes the inactive list meaningful on day one.
UPDATE users u
   SET last_active_at = GREATEST(
         u.created_at,
         coalesce((SELECT max(t.created_at) FROM token_transactions t WHERE t.user_id = u.id),
                  u.created_at)
       )
 WHERE u.last_active_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_users_last_active ON users (last_active_at DESC);
