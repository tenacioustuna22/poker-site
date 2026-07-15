-- Your own cards belong in your hand history even when you folded them, and
-- "folded preflop" should mean preflop — not "never voluntarily put chips in".
-- hole is only ever served back to its owner; folded_street is NULL for
-- players who never folded (and for hands recorded before this migration,
-- where the display falls back to the old vpip guess).
ALTER TABLE hand_players ADD COLUMN hole TEXT[];
ALTER TABLE hand_players ADD COLUMN folded_street TEXT;
