/**
 * A refused duplicate must be answered as a duplicate. The ORM wraps the
 * driver's error, so the code has to be found on the cause.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { errorText, isUniqueViolation, pgErrorCode } from '../../server/utils/db-errors';
import { hasDatabase } from '../helpers/database';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('database error codes', () => {
  const driver = Object.assign(new Error('duplicate key value violates unique constraint "proposal_votes_token_unique"'), { code: '23505' });
  const wrapped = Object.assign(new Error('Failed query: insert into "proposal_votes" …'), { cause: driver });

  it('finds the code on a wrapped error and on a bare one', () => {
    expect(pgErrorCode(wrapped)).toBe('23505');
    expect(pgErrorCode(driver)).toBe('23505');
    expect(isUniqueViolation(wrapped)).toBe(true);
  });

  it('does not mistake other errors, or other codes, for a duplicate', () => {
    expect(isUniqueViolation(new Error('unique snowflake'))).toBe(false);
    expect(isUniqueViolation(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(false);
    expect(isUniqueViolation(Object.assign(new Error('x'), { cause: Object.assign(new Error('fk'), { code: '23503' }) }))).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
  });

  it('gathers the messages of an error and its causes', () => {
    expect(errorText(wrapped)).toContain('Failed query');
    expect(errorText(wrapped)).toContain('duplicate key value');
  });

  it('is what the voting routes and the nomination list use, not message matching', () => {
    const proposals = read('server/routers/proposal-voting.ts');
    expect(proposals.match(/isUniqueViolation\(err\)/g)?.length).toBe(2);
    expect(proposals).not.toMatch(/duplicate key\|unique/);
    expect(read('server/utils/option-collection.ts')).toMatch(/isUniqueViolation\(err\)/);
  });

  it.skipIf(!hasDatabase)('recognises a real duplicate from the database', async () => {
    const { db } = await import('../../server/db');
    const { scheduledSweeps } = await import('../../shared/schema');
    const name = `dup_${Date.now()}`;
    await db.insert(scheduledSweeps).values({ name });
    const second = await db.insert(scheduledSweeps).values({ name }).then(() => null, (e) => e);
    expect(second).not.toBeNull();
    expect(isUniqueViolation(second)).toBe(true);
  });
});
