function sameMembers(a, b) {
  return a.length === b.length && a.every((x) => b.includes(x));
}

export function buildPots(players) {
  const levels = [...new Set(players.filter((p) => p.contributed > 0).map((p) => p.contributed))].sort(
    (a, b) => a - b
  );

  const pots = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (const p of players) {
      amount += Math.max(0, Math.min(p.contributed, level) - prev);
    }
    const eligible = players
      .filter((p) => !p.folded && p.contributed >= level)
      .map((p) => p.id);

    const last = pots[pots.length - 1];
    if (last && (eligible.length === 0 || sameMembers(last.eligible, eligible))) {
      last.amount += amount;
    } else {
      pots.push({ amount, eligible });
    }
    prev = level;
  }
  return pots;
}

export function distributePots(pots, scores, orderFromButton) {
  const winnings = new Map();
  const potResults = [];
  const seatPos = new Map(orderFromButton.map((id, i) => [id, i]));

  for (const pot of pots) {
    let best = -1;
    for (const id of pot.eligible) {
      const s = scores.get(id);
      if (s > best) best = s;
    }
    const winners = pot.eligible
      .filter((id) => scores.get(id) === best)
      .sort((a, b) => seatPos.get(a) - seatPos.get(b));

    if (winners.length === 0) {
      throw new Error('Pot has no eligible winner — invalid hand state');
    }

    const share = Math.floor(pot.amount / winners.length);
    let remainder = pot.amount - share * winners.length;

    for (const id of winners) {
      const extra = remainder > 0 ? 1 : 0;
      remainder -= extra;
      winnings.set(id, (winnings.get(id) ?? 0) + share + extra);
    }
    potResults.push({ amount: pot.amount, winners });
  }

  return { winnings, potResults };
}
