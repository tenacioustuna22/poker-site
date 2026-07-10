import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { Hand } from '../src/game/hand.js';

function randomAction(legal) {
  const options = [];
  if (legal.check) options.push({ type: 'check' }, { type: 'check' });
  if (legal.call) options.push({ type: 'call' }, { type: 'call' });
  if (legal.fold) options.push({ type: 'fold' });
  if (legal.raise) {
    const { minTo, maxTo } = legal.raise;
    const to = minTo + randomInt(Math.max(1, maxTo - minTo + 1));
    options.push({ type: 'raise', to });
  }
  return options[randomInt(options.length)];
}

test('fuzz: 3000 random hands preserve chips and always complete', () => {
  for (let i = 0; i < 3000; i++) {
    const numPlayers = 2 + randomInt(7);
    const players = [];
    for (let p = 0; p < numPlayers; p++) {
      players.push({ id: `p${p}`, stack: 20 + randomInt(3000) });
    }
    const totalBefore = players.reduce((s, p) => s + p.stack, 0);
    const button = randomInt(numPlayers);

    const h = new Hand({
      players,
      button,
      smallBlind: 10,
      bigBlind: 20,
      straddle: randomInt(3) === 0,
      sevenDeuce: randomInt(3) === 0,
    });

    let safety = 500;
    while (h.phase !== 'complete' && safety-- > 0) {
      if (h.phase === 'acting') {
        const actorId = h.currentActorId();
        const legal = h.legalActions(actorId);
        h.act(actorId, randomAction(legal));
      } else if (h.phase === 'ritOffer') {
        const pending = h.players.filter((p) => !p.folded && !h.ritVotes.has(p.id));
        if (pending.length === 0 || randomInt(4) === 0) h.resolveRitTimeout();
        else h.respondRit(pending[0].id, randomInt(2) === 0);
      } else if (h.phase === 'runout') {
        h.advanceRunout();
      }
    }

    assert.equal(h.phase, 'complete', `hand ${i} did not complete`);
    const totalAfter = h.players.reduce((s, p) => s + p.stack, 0);
    assert.equal(totalAfter, totalBefore, `hand ${i} leaked chips`);

    const paidOut = h.result.winners.reduce((s, w) => s + w.amount, 0);
    const potTotal = h.result.pots.reduce((s, p) => s + p.amount, 0);
    assert.equal(paidOut, potTotal, `hand ${i} payout mismatch`);

    for (const p of h.players) {
      assert.ok(p.stack >= 0, `hand ${i}: negative stack for ${p.id}`);
    }
  }
});
