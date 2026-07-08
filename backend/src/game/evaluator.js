export const CATEGORY_NAMES = [
  'High Card',
  'Pair',
  'Two Pair',
  'Three of a Kind',
  'Straight',
  'Flush',
  'Full House',
  'Four of a Kind',
  'Straight Flush',
];

function pack(category, ...ranks) {
  let score = category;
  for (let i = 0; i < 5; i++) score = score * 15 + (ranks[i] ?? 0);
  return score;
}

function straightHigh(rankSet) {
  const ranks = [...rankSet].sort((a, b) => b - a);
  if (rankSet.has(14)) ranks.push(1);
  let run = 1;
  for (let i = 1; i < ranks.length; i++) {
    if (ranks[i] === ranks[i - 1] - 1) {
      run++;
      if (run === 5) return ranks[i] + 4;
    } else {
      run = 1;
    }
  }
  return 0;
}

function evaluate(cards) {
  const counts = new Map();
  const suits = new Map();
  for (const c of cards) {
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
    if (!suits.has(c.suit)) suits.set(c.suit, []);
    suits.get(c.suit).push(c.rank);
  }

  let flushRanks = null;
  for (const ranks of suits.values()) {
    if (ranks.length >= 5) flushRanks = ranks.sort((a, b) => b - a);
  }

  if (flushRanks) {
    const sfHigh = straightHigh(new Set(flushRanks));
    if (sfHigh) return { score: pack(8, sfHigh), category: 8 };
  }

  const byCount = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || b[0] - a[0]
  );
  const ranksDesc = [...counts.keys()].sort((a, b) => b - a);

  const [topRank, topCount] = byCount[0];

  if (topCount === 4) {
    const kicker = ranksDesc.find((r) => r !== topRank);
    return { score: pack(7, topRank, kicker), category: 7 };
  }

  if (topCount === 3) {
    const pairRank = byCount
      .slice(1)
      .filter(([, n]) => n >= 2)
      .map(([r]) => r)
      .sort((a, b) => b - a)[0];
    if (pairRank !== undefined) {
      return { score: pack(6, topRank, pairRank), category: 6 };
    }
  }

  if (flushRanks) {
    return { score: pack(5, ...flushRanks.slice(0, 5)), category: 5 };
  }

  const stHigh = straightHigh(new Set(ranksDesc));
  if (stHigh) return { score: pack(4, stHigh), category: 4 };

  if (topCount === 3) {
    const kickers = ranksDesc.filter((r) => r !== topRank).slice(0, 2);
    return { score: pack(3, topRank, ...kickers), category: 3 };
  }

  if (topCount === 2) {
    const pairs = byCount.filter(([, n]) => n === 2).map(([r]) => r).sort((a, b) => b - a);
    if (pairs.length >= 2) {
      const [hi, lo] = pairs;
      const kicker = ranksDesc.find((r) => r !== hi && r !== lo);
      return { score: pack(2, hi, lo, kicker), category: 2 };
    }
    const kickers = ranksDesc.filter((r) => r !== topRank).slice(0, 3);
    return { score: pack(1, topRank, ...kickers), category: 1 };
  }

  return { score: pack(0, ...ranksDesc.slice(0, 5)), category: 0 };
}

export function evaluateHand(cards) {
  const { score, category } = evaluate(cards);
  return { score, category, name: CATEGORY_NAMES[category] };
}

const RANK_WORDS = {
  2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight',
  9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace',
};
const RANK_PLURALS = {
  2: 'Twos', 3: 'Threes', 4: 'Fours', 5: 'Fives', 6: 'Sixes', 7: 'Sevens', 8: 'Eights',
  9: 'Nines', 10: 'Tens', 11: 'Jacks', 12: 'Queens', 13: 'Kings', 14: 'Aces',
};

// Player-facing label for the hand they currently hold, from any number of
// cards (two preflop up to seven on the river).
export function describeHand(cards) {
  const { category } = evaluate(cards);
  if (category === 0) {
    const high = Math.max(...cards.map((c) => c.rank));
    return `${RANK_WORDS[high]} high`;
  }
  if (category === 1) {
    const counts = new Map();
    for (const c of cards) counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
    const pairRank = [...counts.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[0] - a[0])[0][0];
    return `Pair of ${RANK_PLURALS[pairRank]}`;
  }
  return CATEGORY_NAMES[category];
}
