-- Feature-testing feedback: plain stakes-based names instead of theme names.
-- Guards match on the stakes too, so a custom table that happens to share a
-- name is left alone.
UPDATE tables SET name = 'Small Stakes'
WHERE name = 'Emerald Room' AND small_blind = 10 AND big_blind = 20;

UPDATE tables SET name = 'Medium Stakes'
WHERE name = 'Velvet Room' AND small_blind = 25 AND big_blind = 50;

UPDATE tables SET name = 'Large Stakes'
WHERE name = 'Midnight Room' AND small_blind = 50 AND big_blind = 100;
