-- Table stats are private by default. Viewing is mutual: you only see
-- another player's stats if you are public and so are they.
ALTER TABLE users ADD COLUMN IF NOT EXISTS stats_public BOOLEAN NOT NULL DEFAULT false;
