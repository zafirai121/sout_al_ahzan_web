// The address Supabase sends a browser back to, after Google or Facebook or a
// link in an e-mail: what it gives comes in the address's #part (the client's
// implicit flow), and the client reads it, then clears it.
// (tests: scripts/site/auth_return.test.mjs)

/** A #part Supabase sent back: a session, or why there is none */
export const AUTH_RETURN = /(?:^#|&)(?:access_token|error_description)=/;

/** Back from Supabase with a session or its error ([hash]: location.hash) */
export const isAuthReturn = (hash: string): boolean => AUTH_RETURN.test(hash);

/** Back from a "new password" e-mail link: a session to set the new password with */
export const isRecoveryReturn = (hash: string): boolean =>
  /(?:^#|&)type=recovery(?:&|$)/.test(hash) && /(?:^#|&)access_token=/.test(hash);

/**
 * Where Google or Facebook sends them back: this very page, without its own
 * #part (the session comes back in one, and two would not be read).
 */
export const returnAddress = (at: { origin: string; pathname: string; search: string }): string =>
  `${at.origin}${at.pathname}${at.search}`;
