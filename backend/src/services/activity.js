import { query } from '../db/pool.js';

// Anything a signed-in player does counts as being here, but writing that down
// on every request would be a wasted round-trip per click. Five-minute
// resolution is already far finer than the "how many days idle" question this
// answers, so the UPDATE no-ops for all but the first request in each window.
// Fire-and-forget: a missed heartbeat must never fail the request it rode in on.
export function touchActivity(userId) {
  if (!userId) return Promise.resolve();
  return query(
    `UPDATE users SET last_active_at = now()
      WHERE id = $1
        AND (last_active_at IS NULL OR last_active_at < now() - interval '5 minutes')`,
    [userId]
  ).catch(() => {});
}

export function recordLogin(userId) {
  return query(
    `UPDATE users SET last_login_at = now(), last_active_at = now() WHERE id = $1`,
    [userId]
  );
}
