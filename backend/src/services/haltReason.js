// Its own module, with no imports: the audit script is a separate process with
// its own pool, and pulling in halt.js would drag the server's pool in with it
// and leave the script hanging on an open handle at exit.
//
// Matched exactly, so a halt raised for silence can be told apart from a halt
// raised for a real imbalance — the first lifts itself when the audit returns,
// the second only ever lifts through repair-balances.
export const STALE_AUDIT_REASON = 'the audit stopped running — the books have gone unwatched';
