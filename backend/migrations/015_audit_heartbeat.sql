-- The audit is the only thing watching for money that moves outside a hand, and
-- until now nothing watched the watchman: if the scheduled task were deleted on
-- moving day, or Node were upgraded out from under it, the club would carry on
-- dealing with no oversight and nothing would ever say so.
--
-- Stamped on every successful run, so the server can notice the silence.
ALTER TABLE system_state ADD COLUMN IF NOT EXISTS last_audit_at TIMESTAMPTZ;

-- Seed it, or an existing deployment would look like it had never been audited
-- and would halt itself six hours after this lands.
UPDATE system_state SET last_audit_at = now() WHERE last_audit_at IS NULL;
