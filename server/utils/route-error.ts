/**
 * What a route does with an error it is about to answer with a 500.
 *
 * 164 handlers used to catch, answer "Failed to …" and drop the error. The
 * member saw a failure and the operator saw nothing: no log line, no stack,
 * no way to tell a bug from a database outage. Every such handler now calls
 * `reportRouteError` first.
 *
 * One exception, kept on purpose. The paths below belong to anonymous voting
 * and the anonymous polling panel. Their unlinkability rests on the server
 * not writing a timestamped line each time one is called (see
 * docs/compliance/AUDIT_IDENTITY_VOTE_ANONYMITY.md §G7), and a database error
 * message can carry the query's parameters, the ballot among them. A failure
 * there is therefore only counted. The count is in /api/ready, so a spike is
 * still visible, without saying when each one happened or what it contained.
 */
import { logger } from './logger';

export const UNLINKABLE_PATH_SEGMENTS: readonly string[] = [
  '/blind-sign',
  '/anonymous-vote',
  '/verify-receipt',
  '/blind-key',
  // Anonymous panel paths — the enrollment token and panel-token requests
  // must not be timestamped next to authenticated /panel/enroll/sign calls.
  '/panel/register',
  '/panel/me',
  '/panel/profile',
  '/instrument',
  '/respond',
];

export function isUnlinkablePath(path: string): boolean {
  return UNLINKABLE_PATH_SEGMENTS.some((segment) => path.endsWith(segment) || path.includes(`${segment}/`));
}

let unlinkableFailures = 0;
let failures = 0;

/** Failures since this process started: all routes, and the uncounted-in-logs ones. */
export function routeFailureCounts(): { total: number; unlinkable: number } {
  return { total: failures, unlinkable: unlinkableFailures };
}

type RequestLike = { method?: string; path?: string; originalUrl?: string; user?: { id?: number } } | undefined;

export function reportRouteError(req: RequestLike, error: unknown): void {
  failures += 1;
  const path = req?.path ?? req?.originalUrl?.split('?')[0] ?? 'unknown';
  if (isUnlinkablePath(path)) {
    unlinkableFailures += 1;
    return;
  }
  const err = error instanceof Error ? error : new Error(String(error));
  logger.error(`${req?.method ?? '?'} ${path} failed: ${err.message}`, {
    method: req?.method,
    path,
    userId: req?.user?.id,
    stack: err.stack,
  });
  // Sentry is a no-op unless SENTRY_DSN is set; its own scrubbing applies.
  import('./sentry')
    .then(({ Sentry }) => Sentry.captureException(err))
    .catch(() => {});
}
