/**
 * Writes that must land together or not at all, and rules the database
 * enforces when two requests race past the application's own check.
 *
 * Needs a database (DATABASE_URL); skipped without one.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { hasDatabase } from '../helpers/database';

const tag = `atomic${process.pid}${Date.now().toString(36)}`;
const createdUserIds: number[] = [];
const createdCommunityIds: number[] = [];

const consent = { consentVersion: 'test', consentTextHash: 'x'.repeat(64), locale: 'en' };
const activity = { deviceFingerprint: null, ipAddress: null, action: 'registration', userAgent: null };
const account = (name: string) => ({ username: name, name, email: `${name}@example.invalid`, requiresConsent: false } as any);

async function load() {
  const [{ db }, schema, orm, storage, errors] = await Promise.all([
    import('../../server/db'), import('../../shared/schema'), import('drizzle-orm'),
    import('../../server/storage'), import('../../server/utils/db-errors'),
  ]);
  return { db, schema, orm, ...storage, ...errors };
}

afterAll(async () => {
  if (!hasDatabase) return;
  const { db, schema, orm } = await load();
  for (const id of createdCommunityIds) {
    const bodies = await db.select({ id: schema.sortitionBodies.id }).from(schema.sortitionBodies).where(orm.eq(schema.sortitionBodies.communityId, id));
    for (const body of bodies) await db.delete(schema.sortitionMembers).where(orm.eq(schema.sortitionMembers.bodyId, body.id));
    await db.delete(schema.sortitionBodies).where(orm.eq(schema.sortitionBodies.communityId, id));
    await db.delete(schema.communities).where(orm.eq(schema.communities.id, id));
  }
  for (const id of createdUserIds) {
    await db.delete(schema.passwordResetTokens).where(orm.eq(schema.passwordResetTokens.userId, id));
    await db.delete(schema.accountActivity).where(orm.eq(schema.accountActivity.userId, id));
    await db.delete(schema.users).where(orm.eq(schema.users.id, id));
  }
});

describe.skipIf(!hasDatabase)('registration', () => {
  it('writes the account, its consent and its first activity line together', async () => {
    const { db, schema, orm, userRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}a`), consent, activity);
    createdUserIds.push(user.id);
    const consents = await db.select().from(schema.userConsents).where(orm.eq(schema.userConsents.userId, user.id));
    const log = await db.select().from(schema.accountActivity).where(orm.eq(schema.accountActivity.userId, user.id));
    expect(consents).toHaveLength(1);
    expect(log.map((row) => row.action)).toEqual(['registration']);
  });

  it('leaves no account behind when the consent cannot be recorded', async () => {
    const { userRepo } = await load();
    await expect(userRepo.registerUser(account(`${tag}b`), { ...consent, consentVersion: null as any }, activity)).rejects.toThrow();
    expect(await userRepo.getUserByUsername(`${tag}b`)).toBeUndefined();
  });

  it('refuses a handle or an address that differs only in case, and says which', async () => {
    const { userRepo, isUniqueViolation, violatedConstraint } = await load();
    const first = await userRepo.registerUser(account(`${tag}c`), consent, activity);
    createdUserIds.push(first.id);

    const sameHandle = await userRepo.registerUser(
      { ...account(`${tag}C`), email: `${tag}other@example.invalid` }, consent, activity,
    ).catch((error) => error);
    expect(isUniqueViolation(sameHandle)).toBe(true);
    expect(violatedConstraint(sameHandle)).toMatch(/username/);

    const sameAddress = await userRepo.registerUser(
      { ...account(`${tag}d`), email: `${tag}C@EXAMPLE.invalid` }, consent, activity,
    ).catch((error) => error);
    expect(isUniqueViolation(sameAddress)).toBe(true);
    expect(violatedConstraint(sameAddress)).toMatch(/email/);
  });
});

describe.skipIf(!hasDatabase)('password reset links', () => {
  it('a new link retires the previous one', async () => {
    const { userRepo, credentialRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}e`), consent, activity);
    createdUserIds.push(user.id);
    const expiresAt = new Date(Date.now() + 60_000);
    await credentialRepo.issueResetToken({ userId: user.id, tokenHash: `${tag}-one`, issuedById: null, expiresAt });
    await credentialRepo.issueResetToken({ userId: user.id, tokenHash: `${tag}-two`, issuedById: null, expiresAt });
    expect((await credentialRepo.findResetToken(`${tag}-one`))?.usedAt).toBeInstanceOf(Date);
    expect((await credentialRepo.findResetToken(`${tag}-two`))?.usedAt).toBeNull();
  });

  it('works once: the second use changes nothing', async () => {
    const { userRepo, credentialRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}f`), consent, activity);
    createdUserIds.push(user.id);
    const { id } = await credentialRepo.issueResetToken({
      userId: user.id, tokenHash: `${tag}-once`, issuedById: null, expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await credentialRepo.completePasswordReset(id, user.id, 'first-hash')).toBe(true);
    expect(await credentialRepo.completePasswordReset(id, user.id, 'second-hash')).toBe(false);
    expect((await userRepo.getUser(user.id))?.password).toBe('first-hash');
  });
});

describe.skipIf(!hasDatabase)('a sortition draw', () => {
  it('leaves no body behind when a seat cannot be written', async () => {
    const { db, schema, userRepo, communityRepo, sortitionRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}g`), consent, activity);
    createdUserIds.push(user.id);
    const [community] = await db.insert(schema.communities).values({ name: `${tag} community`, creatorId: user.id }).returning();
    createdCommunityIds.push(community.id);
    const body = { communityId: community.id, proposalId: null, purpose: 'scoring', size: 2, status: 'active', selectedAt: new Date() } as any;

    await expect(sortitionRepo.createBodyWithMembers(body, [user.id, -1])).rejects.toThrow();
    expect(await sortitionRepo.listBodiesForCommunity(community.id)).toHaveLength(0);

    const drawn = await sortitionRepo.createBodyWithMembers(body, [user.id]);
    expect(await sortitionRepo.getSortitionMembers(drawn.id)).toHaveLength(1);
    expect((await communityRepo.getCommunity(community.id))?.id).toBe(community.id);
  });
});
