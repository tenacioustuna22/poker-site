-- Feature-testing feedback: the three default rooms shouldn't all play the
-- same stakes. Guards keep custom tables that share a name untouched.
UPDATE tables SET small_blind = 25, big_blind = 50
WHERE name = 'Velvet Room' AND small_blind = 10;

UPDATE tables SET small_blind = 50, big_blind = 100, min_buy_in = 2000, max_buy_in = 8000
WHERE name = 'Midnight Room' AND small_blind = 10;
