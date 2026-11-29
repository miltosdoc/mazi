/**
 * Recognising a PostgreSQL error by its code.
 *
 * The ORM wraps what the driver throws: the error a route catches says
 * "Failed query: insert into …" and the driver's own error — with the code
 * and "duplicate key value violates unique constraint" — is its `cause`.
 * Three places decided "this is a duplicate" by matching the message text or
 * reading `err.code` directly. After the wrap they matched nothing, so a
 * second ballot with a used token, a second request for a ballot token and a
 * repeated nomination were all still refused by the database but answered
 * with a 500 instead of the 409 that explains why.
 */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The SQLSTATE of a database error, looking through wrapped causes. */
export function pgErrorCode(err: unknown): string | undefined {
  let current: any = err;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current.code === 'string' && SQLSTATE.test(current.code)) return current.code;
    current = current.cause;
  }
  return undefined;
}

/** A row that would break a unique index or constraint (SQLSTATE 23505). */
export function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23505';
}

/** The name of the index or constraint a database error names, looking through wrapped causes. */
export function violatedConstraint(err: unknown): string | undefined {
  let current: any = err;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current.constraint === 'string' && current.constraint) return current.constraint;
    current = current.cause;
  }
  return undefined;
}

/** The error's message together with those of its causes, for errors that carry no code. */
export function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: any = err;
  for (let depth = 0; current && depth < 5; depth += 1) {
    parts.push(String(current.message ?? current));
    current = current.cause;
  }
  return parts.join(' | ');
}
