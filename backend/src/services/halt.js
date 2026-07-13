import { query } from '../db/pool.js';
import { log } from '../log.js';

// Cached so the hot paths (dealing, socket handshakes) don't hit the database on
// every check. The flag only ever moves through this module, and the repair
// command runs against a stopped server, so the cache cannot go stale under us.
let halted = null;

export async function loadHalt() {
  const { rows } = await query(`SELECT halted_at, reason FROM system_state WHERE id`);
  halted = rows[0]?.halted_at ? { at: rows[0].halted_at, reason: rows[0].reason } : null;
  return halted;
}

export function haltState() {
  return halted;
}

export function isHalted() {
  return halted !== null;
}

// Called when the books stop adding up. Deliberately not recoverable from
// inside the process: the flag is in the database precisely so that a restart —
// which NSSM will do for us — cannot shrug it off and carry on dealing.
export async function halt(reason) {
  if (halted) return halted;
  await query(
    `UPDATE system_state SET halted_at = now(), reason = $1 WHERE id AND halted_at IS NULL`,
    [reason]
  );
  await loadHalt();
  log.fatal({ reason }, 'CLUB HALTED — no further play until the books are repaired');
  return halted;
}

export async function clearHalt() {
  await query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
  halted = null;
}
