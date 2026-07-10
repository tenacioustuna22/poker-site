import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { Table } from '../src/game/table.js';

test('fuzz: 300 multi-hand table sessions conserve chips through sits, leaves, and busts', () => {
  for (let session = 0; session < 300; session++) {
    const t = new Table({
      id: 't',
      name: 'Fuzz',
      smallBlind: 10,
      bigBlind: 20,
      minBuyIn: 100,
      maxBuyIn: 4000,
    });

    let nextUser = 0;
    let bankRoll = 0; // chips known to be off the table (settled or never seated)
    let onTable = 0;

    const trySit = () => {
      const open = [];
      for (let i = 0; i < 8; i++) if (!t.seats[i]) open.push(i);
      if (open.length === 0) return;
      const chips = 100 + randomInt(3901);
      const userId = `u${nextUser++}`;
      t.sit(open[randomInt(open.length)], { userId, nickname: userId, chips });
      onTable += chips;
    };

    trySit();
    trySit();
    trySit();

    for (let handNum = 0; handNum < 10; handNum++) {
      if (randomInt(3) === 0) trySit();
      if (!t.canStartHand()) break;
      t.startHand();

      let safety = 300;
      while (t.hand.phase !== 'complete' && safety-- > 0) {
        if (t.hand.phase === 'ritOffer') {
          const pending = t.hand.players.filter((p) => !p.folded && !t.hand.ritVotes.has(p.id));
          if (pending.length === 0 || randomInt(4) === 0) t.resolveRitTimeout();
          else t.respondRit(pending[0].id, randomInt(2) === 0);
          continue;
        }
        if (t.hand.phase === 'runout') {
          t.advanceRunout();
          continue;
        }

        if (randomInt(12) === 0) {
          const seated = t.seats.filter(Boolean).map((s) => s.userId);
          const target = seated[randomInt(seated.length)];
          if (target !== undefined) {
            const out = t.leave(target);
            if (out) {
              bankRoll += out.chips;
              onTable -= out.chips;
            }
          }
          if (t.hand.phase !== 'acting') continue;
        }

        const currentActor = t.hand.currentActorId();
        if (currentActor === null) break;
        const legal = t.hand.legalActions(currentActor);
        const choices = [];
        if (legal.check) choices.push({ type: 'check' }, { type: 'check' });
        if (legal.call) choices.push({ type: 'call' }, { type: 'call' });
        if (legal.fold) choices.push({ type: 'fold' });
        if (legal.raise) {
          const to = legal.raise.minTo + randomInt(Math.max(1, legal.raise.maxTo - legal.raise.minTo + 1));
          choices.push({ type: 'raise', to });
        }
        t.act(currentActor, choices[randomInt(choices.length)]);
      }

      assert.ok(safety > 0, `session ${session} hand ${handNum} did not terminate`);

      for (const s of t.takeSettlements()) {
        bankRoll += s.chips;
        onTable -= s.chips;
      }

      const seatedChips = t.seats.filter(Boolean).reduce((sum, s) => sum + s.chips, 0);
      assert.equal(seatedChips, onTable, `session ${session} hand ${handNum}: table chips drifted`);
    }

    for (const s of t.seats.filter(Boolean)) {
      const out = t.leave(s.userId);
      if (out) {
        bankRoll += out.chips;
        onTable -= out.chips;
      }
    }
    assert.equal(onTable, 0, `session ${session}: chips left behind after everyone cashed out`);
  }
});
