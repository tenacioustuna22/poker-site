-- Player-created rooms that sit empty are closed automatically. Closing is a
-- soft delete: hands cascade off tables, so the row must survive for hand
-- history and the leaderboard to stay intact.
ALTER TABLE tables ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
