import { randomInt } from 'node:crypto';

export const SUITS = ['s', 'h', 'd', 'c'];
export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const RANK_CHARS = { 10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const CHAR_RANKS = { T: 10, J: 11, Q: 12, K: 13, A: 14 };

export function newDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) deck.push({ rank, suit });
  }
  return deck;
}

export function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function shuffledDeck() {
  return shuffle(newDeck());
}

export function cardToString({ rank, suit }) {
  return (RANK_CHARS[rank] ?? String(rank)) + suit;
}

export function parseCard(str) {
  const rankChar = str.slice(0, -1);
  const suit = str.slice(-1);
  const rank = CHAR_RANKS[rankChar] ?? Number(rankChar);
  return { rank, suit };
}

export function parseCards(str) {
  return str.trim().split(/\s+/).map(parseCard);
}
