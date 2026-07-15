import { cardToString } from './cards.js';

// Derives per-player stat flags from a completed hand, for the profile
// stats the PRD tracks: VPIP, PFR, flop c-bet, WTSD, hands won — plus the
// player's own hole cards and the street they folded on, for hand history.
export function deriveHandStats(hand) {
  if (hand.phase !== 'complete') throw new Error('Hand is not complete');

  const actions = hand.events.filter((e) => e.type === 'action');
  const preflop = actions.filter((a) => a.street === 'preflop');
  const flop = actions.filter((a) => a.street === 'flop');
  const flopDealt = hand.board.length >= 3;
  const preflopFolds = new Set(preflop.filter((a) => a.action === 'fold').map((a) => a.playerId));
  const aggressorId = [...preflop].reverse().find((a) => a.action === 'raise')?.playerId ?? null;

  // C-bet: the preflop aggressor opens the betting on the flop. If someone
  // bets into them first, the opportunity is gone.
  let cbetOpp = false;
  let cbet = false;
  if (aggressorId && flopDealt) {
    for (const a of flop) {
      if (a.playerId === aggressorId) {
        cbetOpp = true;
        cbet = a.action === 'raise';
        break;
      }
      if (a.action === 'raise') break;
    }
  }

  const winners = new Map((hand.result.winners ?? []).map((w) => [w.playerId, w.amount]));
  const showdownIds = new Set((hand.result.showdown ?? []).map((s) => s.playerId));

  // Seven-deuce bounties move chips outside the pot; fold them into each
  // player's net so recorded hands stay zero-sum.
  const bountyDelta = new Map();
  for (const b of hand.result.bounties ?? []) {
    bountyDelta.set(b.playerId, (bountyDelta.get(b.playerId) ?? 0) + b.total);
    for (const f of b.from) {
      bountyDelta.set(f.playerId, (bountyDelta.get(f.playerId) ?? 0) - f.amount);
    }
  }

  return hand.players.map((p) => {
    const mine = preflop.filter((a) => a.playerId === p.id);
    const sawFlop = flopDealt && !preflopFolds.has(p.id);
    return {
      userId: p.id,
      hole: p.hole.map(cardToString),
      foldedStreet:
        actions.find((a) => a.playerId === p.id && a.action === 'fold')?.street ?? null,
      vpip: mine.some((a) => a.action === 'call' || a.action === 'raise'),
      pfr: mine.some((a) => a.action === 'raise'),
      sawFlop,
      cbetOpp: cbetOpp && p.id === aggressorId,
      cbet: cbet && p.id === aggressorId,
      showdown: sawFlop && showdownIds.has(p.id),
      won: (winners.get(p.id) ?? 0) > 0,
      chipsDelta: (winners.get(p.id) ?? 0) - p.contributed + (bountyDelta.get(p.id) ?? 0),
    };
  });
}
