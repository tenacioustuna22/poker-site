-- Membership becomes a monthly term instead of a manual switch: the host
-- grants months, the term runs out on its own, and players can opt in to
-- auto-renewal paid from their token balance.
ALTER TABLE users ADD COLUMN IF NOT EXISTS member_until TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS member_autorenew BOOLEAN NOT NULL DEFAULT false;

-- Everyone the host had switched on gets a fresh month under the new rules.
UPDATE users SET member_until = now() + interval '1 month'
WHERE is_member = true AND is_admin = false AND member_until IS NULL;

ALTER TABLE users DROP COLUMN IF EXISTS is_member;
