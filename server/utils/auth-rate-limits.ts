/**
 * Rate limits for signing in, registering and recovering an account.
 *
 * Counters are kept in memory, per server instance: with several instances
 * behind a load balancer each keeps its own count, so the effective ceiling
 * is this number times the number of instances.
 */
import rateLimit from "express-rate-limit";
import { RESET_REQUESTS_PER_IP_PER_HOUR } from "../utils/password-reset";

// ── Rate limits ──────────────────────────────────────────────────────
//
// These used to be one bucket of 10 per quarter-hour shared by login,
// registration, both reset endpoints and address confirmation. That was
// fine while the only way to spend it was to try passwords. It stopped
// being fine the moment reset-by-email existed, because the recovery flow
// now spends the login budget on the way through: opening the reset page
// costs a check, saving the password costs another, clicking the
// confirmation link costs a third — and then the member, having done
// everything right, is told "too many requests" the first time they try
// the password they just set. Locking someone out at the end of account
// recovery is the exact failure recovery exists to prevent.
//
// So: three buckets, each sized for what it protects.
const limiterBase = {
  standardHeaders: true as const,
  legacyHeaders: false as const,
  skip: (req: any) => req.method === "GET" || process.env.DEMO_MODE === "true",
};

const demo = process.env.DEMO_MODE === "true";

/**
 * Password guessing. Successful sign-ins are not counted — the limit
 * exists to slow down someone trying passwords, and a correct password is
 * not an attempt at guessing. Without this, a shared office address burns
 * its allowance on people simply signing in.
 */
export const loginLimiter = rateLimit({
  ...limiterBase,
  windowMs: 15 * 60 * 1000,
  max: demo ? 999 : 10,
  skipSuccessfulRequests: true,
});

/**
 * State-changing account actions: registration, setting a new password,
 * the mobile OAuth handoff. Rare per person, expensive to get wrong.
 */
export const sensitiveLimiter = rateLimit({
  ...limiterBase,
  windowMs: 15 * 60 * 1000,
  max: demo ? 999 : 10,
});

/**
 * Landing on a link from an email: "is this token still good?".
 *
 * Fires on every page load, including a reload and a mail client's own
 * prefetch, so it needs headroom. It is also the cheapest thing here to
 * get wrong from an attacker's side — the tokens are 256 bits, so this
 * limit is about noise, not about guessing.
 */
export const tokenCheckLimiter = rateLimit({
  ...limiterBase,
  windowMs: 15 * 60 * 1000,
  max: demo ? 999 : 40,
});


// Tighter than the login bucket: a login attempt costs the attacker a guess,
// but a reset request costs us an email and costs the account holder an
// unwanted message, so the ceiling per address is lower. Both ceilings
// live in utils/password-reset.ts alongside the token rules.
export const resetRequestLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: process.env.DEMO_MODE === "true" ? 999 : RESET_REQUESTS_PER_IP_PER_HOUR,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.DEMO_MODE === "true",
});
