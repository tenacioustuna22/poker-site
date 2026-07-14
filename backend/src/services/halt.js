import { query } from '../db/pool.js';
import { log } from '../log.js';

// Cached so the hot paths (dealing, socket handshakes) don't hit the database on
// every check. The flag only ever moves through this module, and the repair
// command runs against a stopped server, so the cache cannot go stale under us.
let halted = null;
let lastAuditAt = null;
let pausedAt = null;
// A halt raised here that has not reached the database yet. The kill switch
// must work even when the database is having a bad moment, so the in-memory
// flag is authoritative until the write lands — and the poll keeps retrying
// the write instead of letting a re-read erase the flag.
let unpersisted = false;

// A halt raised because the audit went quiet lifts itself once the audit comes
// back: the condition that caused it is gone. Without that you would clear the
// halt, the server would poll, still find silence, and stop the club again
// fifteen seconds later — a loop with no way out.
export { STALE_AUDIT_REASON } from './haltReason.js';
import { STALE_AUDIT_REASON as SILENCE } from './haltReason.js';

export async function loadHalt() {
  // A locally-raised halt the database hasn't heard about yet is retried, not
  // re-read: reading first would find no flag and quietly un-halt the club.
  if (unpersisted && halted) {
    await persistHalt(halted.reason);
  }
  const { rows } = await query(
    `SELECT halted_at, reason, last_audit_at, paused_at FROM system_state WHERE id`
  );
  lastAuditAt = rows[0]?.last_audit_at ?? null;
  pausedAt = rows[0]?.paused_at ?? null;
  if (rows[0]?.halted_at) {
    halted = { at: rows[0].halted_at, reason: rows[0].reason };
    unpersisted = false;
  } else if (!unpersisted) {
    halted = null;
  }
  return halted;
}

async function persistHalt(reason) {
  try {
    await query(
      `UPDATE system_state SET halted_at = now(), reason = $1 WHERE id AND halted_at IS NULL`,
      [reason]
    );
    unpersisted = false;
  } catch (err) {
    log.error({ err: err.message }, 'halt is held in memory only — retrying on the next poll');
  }
}

export function haltState() {
  return halted;
}

export function isHalted() {
  return halted !== null;
}

// How long the books have gone unwatched. Never audited reads as forever.
export function auditSilenceMs() {
  if (!lastAuditAt) return Infinity;
  return Date.now() - new Date(lastAuditAt).getTime();
}

export function lastAudit() {
  return lastAuditAt;
}

export function haltedForSilence() {
  return halted?.reason === SILENCE;
}

// The host's pause: benign, instant, and its own flag — a pause is not a halt.
// Nothing new starts (hands, seats, buy-ins), but the live hand finishes and
// players can always cash out, because the books are not in doubt.
export function isPaused() {
  return pausedAt !== null;
}

export function pauseState() {
  return pausedAt;
}

export async function setPaused(on) {
  await query(`UPDATE system_state SET paused_at = $1 WHERE id`, [on ? new Date() : null]);
  pausedAt = on ? new Date() : null;
  log.info({ paused: Boolean(on) }, on ? 'club paused by the host' : 'club resumed by the host');
  return pausedAt;
}

// Called when the books stop adding up. The in-memory flag goes up FIRST and
// unconditionally — dealing stops in this process even if the database is the
// thing that's broken — and the durable write follows, retried by the poll
// until it lands. The flag lives in the database so that a restart (which NSSM
// performs on a crash) cannot shrug it off and carry on dealing.
export async function halt(reason) {
  if (halted) return halted;
  halted = { at: new Date(), reason };
  unpersisted = true;
  log.fatal({ reason }, 'CLUB HALTED — no further play until the books are repaired');
  await persistHalt(reason);
  return halted;
}

export async function clearHalt() {
  await query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
  halted = null;
  unpersisted = false;
}
