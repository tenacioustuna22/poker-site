import { log } from '../log.js';

// Mail-provider seam: no provider is configured on localhost, so reset links
// land in the server log. Swap this for SES/Postmark/etc. in production.
export function sendPasswordReset({ username, url }) {
  log.info({ username, url }, 'password reset link (no mail provider configured)');
}
