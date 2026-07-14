// Bet sizing presets, in chips (integer cents).
//
// Two menus, because opening the betting and answering someone else's bet are
// not the same decision:
//
//   Nothing to call — you are setting the price. The pot is the only reference
//   that means anything, so the presets are fractions of it.
//
//   A bet in front of you — the bet is the reference, and players think in
//   multiples of it ("three-bet to 3x"). Pot fractions here collapse toward the
//   minimum raise and become a menu of buttons that all do the same thing.
//
// The result is always clamped to the raise the table will actually accept.
// Every raise is re-checked by the server, so this decides what the buttons
// offer, never what the rules allow.

export function clampRaise(to, { minTo, maxTo }) {
  if (!Number.isFinite(to)) return minTo;
  return Math.max(minTo, Math.min(Math.round(to), maxTo));
}

// A pot-sized raise is not the pot. You call first, and then raise by the size
// of the pot that call creates:
//
//   currentBet + fraction x (pot + whatYouOwe)
//
// With nothing to call it collapses to the familiar case — a pot bet is the pot.
export function sizeRaise(fraction, state) {
  const { pot, currentBet, toCall } = state;
  return clampRaise(Math.round(currentBet + fraction * (pot + toCall)), state);
}

export function potPresets(state) {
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
    // Drop a preset that has collapsed onto all-in, or that the minimum raise
    // already swallows — it would be a button that lies about what it does.
    if (p.to >= maxTo || p.to <= minTo) return false;
    return all.findIndex((q) => q.to === p.to) === i;
  });
}

// Multiples of the bet you are facing: 2x means raise *to* twice it. The club's
// own rule is that a raise must at least double the current bet, so 2x is
// exactly the minimum legal raise — which is why it doubles as the default the
// menu opens on, with the slider hard left.
export function multiplierPresets(state) {
  const { currentBet, maxTo } = state;
  const out = [];
  for (const m of [2, 3, 4]) {
    const to = clampRaise(currentBet * m, state);
    // Once a multiple runs into the stack it is an all-in wearing a different
    // label, and every larger multiple is the same number again.
    if (to >= maxTo) break;
    if (out.some((p) => p.to === to)) continue;
    out.push({ key: `${m}x`, label: `${m}x`, to });
  }
  out.push({ key: 'allIn', label: 'ALL-IN', to: maxTo });
  return out;
}

export function presetsFor(state) {
  return state.toCall > 0 ? multiplierPresets(state) : potPresets(state);
}
