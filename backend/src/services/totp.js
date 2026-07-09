import { createHmac, randomBytes } from 'node:crypto';

// RFC 4226 (HOTP) / RFC 6238 (TOTP) on node:crypto — no dependency needed.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let val = 0;
  let out = '';
  for (const b of buf) {
    val = (val << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(val >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  let bits = 0;
  let val = 0;
  const out = [];
  for (const c of str.replace(/=+$/, '').toUpperCase()) {
    const idx = B32.indexOf(c);
    if (idx === -1) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const generateSecret = () => base32Encode(randomBytes(20));

export function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const code =
    (((digest[offset] & 0x7f) << 24) |
      (digest[offset + 1] << 16) |
      (digest[offset + 2] << 8) |
      digest[offset + 3]) %
    1e6;
  return String(code).padStart(6, '0');
}

export const totp = (secret, timeMs = Date.now()) =>
  hotp(base32Decode(secret), Math.floor(timeMs / 30000));

// Accepts the neighbouring 30s windows to absorb clock skew.
export function verifyTotp(secret, code, timeMs = Date.now()) {
  if (!/^\d{6}$/.test(code ?? '')) return false;
  return [-1, 0, 1].some((w) => totp(secret, timeMs + w * 30000) === code);
}

export const otpauthUrl = (username, secret) =>
  `otpauth://totp/No%20Rake%20Club:${encodeURIComponent(username)}?secret=${secret}&issuer=No%20Rake%20Club`;
