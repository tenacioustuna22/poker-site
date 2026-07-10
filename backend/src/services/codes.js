import { randomBytes } from 'node:crypto';

// No 0/O/1/I/L — these codes get read aloud and typed by hand.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const newCode = (length = 8) =>
  Array.from({ length }, () => ALPHABET[randomBytes(1)[0] % ALPHABET.length]).join('');
