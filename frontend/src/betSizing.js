// Bet sizing presets, in chips (integer cents).
//
// "Pot" is the one that trips people up: a pot-sized raise is not the pot. You
// call first, and then raise by the size of the pot that call creates. So the
// amount you end up with in front of you is
//
//   currentBet + fraction x (pot + whatYouOwe)
//
// which preflop at 0.10/0.20 makes a pot raise 0.60, not 0.30. With nothing to
// call it collapses to the familiar case: a pot bet is simply the pot.
//
// The result is clamped to the raise the table will actually accept. Every
// raise is re-checked by the server anyway, so this decides what the buttons
// offer, never what the rules allow.
export function sizeRaise(fraction, { pot, currentBet, toCall, minTo, maxTo }) {
  const raw = currentBet + fraction * (pot + toCall);
  return clampRaise(Math.round(raw), { minTo, maxTo });
}

export function clampRaise(to, { minTo, maxTo }) {
  if (!Number.isFinite(to)) return minTo;
  return Math.max(minTo, Math.min(Math.round(to), maxTo));
}

// A preset is only worth showing if it lands somewhere the slider could not
// reach anyway: once the pot is big enough that half of it buys the whole
// stack, every button would just say "all-in" and the row is noise.
export function presetsFor(state) {
  const { minTo, maxTo } = state;
  // Spelled out rather than ½ and ¾: the vulgar fractions shrink to near-
  // illegibility in the monospace face the felt uses.
  return [
    { key: 'half', label: '1/2 POT', to: sizeRaise(0.5, state) },
    { key: 'threeQuarter', label: '3/4 POT', to: sizeRaise(0.75, state) },
    { key: 'pot', label: 'POT', to: sizeRaise(1, state) },
    { key: 'allIn', label: 'ALL-IN', to: maxTo },
  ].filter((p, i, all) => {
    if (p.key === 'allIn') return true;
    // Drop a fractional preset that has collapsed onto all-in, or that the
    // minimum raise already swallows — it would be a button that lies.
    if (p.to >= maxTo || p.to <= minTo) return false;
    return all.findIndex((q) => q.to === p.to) === i;
  });
}
