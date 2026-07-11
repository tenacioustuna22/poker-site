import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holeWords } from '../src/sockets/tables.js';

test('the dealer describes hole cards in table talk', () => {
  assert.equal(holeWords(['Ks', '6d']), 'king-six offsuit');
  assert.equal(holeWords(['6d', 'Ks']), 'king-six offsuit', 'high card leads either way');
  assert.equal(holeWords(['Ah', 'Qh']), 'ace-queen suited');
  assert.equal(holeWords(['7h', '7c']), 'pocket sevens');
  assert.equal(holeWords(['6h', '6c']), 'pocket sixes');
  assert.equal(holeWords(['2s', '2d']), 'pocket deuces');
  assert.equal(holeWords(['Th', '9h']), 'ten-nine suited');
  assert.equal(holeWords(null), null, 'fold wins reveal nothing');
  assert.equal(holeWords(['Ks']), null);
});
