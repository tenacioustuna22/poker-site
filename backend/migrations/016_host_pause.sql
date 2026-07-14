-- The host's own pause switch. Deliberately a separate flag from halted_at:
-- a halt means the books are in doubt and only a repair lifts it; a pause is
-- benign intent, lifts with one click, and must not page the host's phone or
-- frighten the players. In the same row so one read fetches both.
ALTER TABLE system_state ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ;
