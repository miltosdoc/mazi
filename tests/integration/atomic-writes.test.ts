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
    const votes = await db.select({ id: schema.communityRemovalVotes.id }).from(schema.communityRemovalVotes).where(orm.eq(schema.communityRemovalVotes.communityId, id));
    await db.delete(schema.communityRemovals).where(orm.eq(schema.communityRemovals.communityId, id));
    for (const vote of votes) await db.delete(schema.communityRemovalBallots).where(orm.eq(schema.communityRemovalBallots.voteId, vote.id));
    await db.delete(schema.communityRemovalVotes).where(orm.eq(schema.communityRemovalVotes.communityId, id));
    await db.delete(schema.communityMembers).where(orm.eq(schema.communityMembers.communityId, id));
    await db.delete(schema.communities).where(orm.eq(schema.communities.id, id));
  }
  for (const id of createdUserIds) {
    await db.delete(schema.passwordResetTokens).where(orm.eq(schema.passwordResetTokens.userId, id));
    await db.delete(schema.sortitionNotifications).where(orm.eq(schema.sortitionNotifications.userId, id));
    await db.delete(schema.notificationPreferences).where(orm.eq(schema.notificationPreferences.userId, id));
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

  it('the retention sweep removes used and long-expired links and keeps a live one', async () => {
    const { userRepo, credentialRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}p`), consent, activity);
    createdUserIds.push(user.id);
    const expired = await credentialRepo.issueResetToken({ userId: user.id, tokenHash: `${tag}-expired`, issuedById: null, expiresAt: new Date(Date.now() - 2 * 86_400_000) });
    await credentialRepo.issueResetToken({ userId: user.id, tokenHash: `${tag}-live`, issuedById: null, expiresAt: new Date(Date.now() + 60_000) });
    // Issuing the second retired the first, so it is both used and expired.
    expect(expired.id).toBeGreaterThan(0);
    await credentialRepo.purgeSpent();
    expect(await credentialRepo.findResetToken(`${tag}-expired`)).toBeUndefined();
    expect((await credentialRepo.findResetToken(`${tag}-live`))?.usedAt).toBeNull();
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

describe.skipIf(!hasDatabase)('communities and membership', () => {
  it('a community is created with its founder as a member, and joining twice is one membership', async () => {
    const { userRepo, communityRepo } = await load();
    const founder = await userRepo.registerUser(account(`${tag}h`), consent, activity);
    const other = await userRepo.registerUser(account(`${tag}i`), consent, activity);
    createdUserIds.push(founder.id, other.id);
    const community = await communityRepo.createCommunityWithFounder({ name: `${tag} founded`, creatorId: founder.id } as any);
    createdCommunityIds.push(community.id);
    expect(await communityRepo.getCommunityMemberRole(community.id, founder.id)).toBe('founder');

    await Promise.all([communityRepo.ensureMember(community.id, other.id), communityRepo.ensureMember(community.id, other.id)]);
    await communityRepo.ensureMember(community.id, founder.id);
    const members = await communityRepo.getCommunityMembers(community.id);
    expect(members.map((m) => m.userId).sort()).toEqual([founder.id, other.id].sort());
    expect(await communityRepo.getCommunityMemberRole(community.id, founder.id)).toBe('founder');
  });

  it('only one removal vote can be open for a member, and it is decided once', async () => {
    const { userRepo, communityRepo, memberRemovalRepo } = await load();
    const founder = await userRepo.registerUser(account(`${tag}j`), consent, activity);
    const target = await userRepo.registerUser(account(`${tag}k`), consent, activity);
    createdUserIds.push(founder.id, target.id);
    const community = await communityRepo.createCommunityWithFounder({ name: `${tag} votes`, creatorId: founder.id } as any);
    createdCommunityIds.push(community.id);
    await communityRepo.ensureMember(community.id, target.id);

    const now = new Date();
    const values = { communityId: community.id, targetUserId: target.id, openedByUserId: founder.id, reason: 'test', createdAt: now, closesAt: new Date(now.getTime() + 60_000) };
    const vote = await memberRemovalRepo.openVote(values);
    expect(vote).not.toBeNull();
    expect(await memberRemovalRepo.openVote(values)).toBeNull();
    // The opener's yes was written with the vote.
    expect((await memberRemovalRepo.ownChoices([vote!.id], founder.id)).get(vote!.id)).toBe('yes');

    const tally = { yes: 1, no: 0, eligible: 1 };
    expect((await memberRemovalRepo.decideVote(vote!.id, 'rejected', tally))?.status).toBe('rejected');
    expect(await memberRemovalRepo.decideVote(vote!.id, 'passed', tally)).toBeNull();

    // Removing the member takes the membership and starts the cooldown, together.
    const { removal } = await memberRemovalRepo.applyRemoval({
      communityId: community.id, userId: target.id, reason: 'test', removedByUserId: founder.id, rejoinAfter: new Date(Date.now() + 60_000),
    });
    expect(await communityRepo.isCommunityMember(community.id, target.id)).toBe(false);
    expect((await memberRemovalRepo.activeRemoval(community.id, target.id))?.id).toBe(removal.id);
    expect(await memberRemovalRepo.liftRemoval(community.id, removal.id, founder.id)).toBe(true);
    expect(await memberRemovalRepo.activeRemoval(community.id, target.id)).toBeNull();
  });
});

describe.skipIf(!hasDatabase)('the polling panel enrollment key', () => {
  it('is created once, however many first requests arrive together', async () => {
    process.env.SIGNING_MASTER_KEY ??= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const { keyRepo } = await load();
    const { ensureEnrollmentKey, loadEnrollmentPrivateKey } = await import('../../server/utils/panel-vault');
    const keys = await Promise.all([ensureEnrollmentKey(), ensureEnrollmentKey(), ensureEnrollmentKey()]);
    expect(new Set(keys.map((k) => k.n)).size).toBe(1);
    expect((await keyRepo.listEnrollmentKeys()).filter((k) => k.active)).toHaveLength(1);
    // The stored private part opens: no half-written placeholder was left behind.
    expect((await loadEnrollmentPrivateKey()).n).toBe(keys[0].n);
  });
});

describe.skipIf(!hasDatabase)('a notice to many members', () => {
  it('reaches everyone who has not switched it off, in one go, and a repeat rolls forward instead of stacking', async () => {
    const { db, schema, orm, userRepo, notificationRepo } = await load();
    const { createNotifications } = await import('../../server/utils/notifications');
    const members = [];
    for (const suffix of ['q', 'r', 's']) {
      const user = await userRepo.registerUser(account(`${tag}${suffix}`), consent, activity);
      createdUserIds.push(user.id);
      members.push(user.id);
    }
    await notificationRepo.updatePreferences(members[2], { voteStarted: false });

    const notified = await createNotifications([...members, members[0]], { type: 'vote_started', title: 'Vote open', message: 'A vote opened', proposalId: undefined });
    expect(notified).toBe(2);
    const stored = await db.select().from(schema.sortitionNotifications).where(orm.inArray(schema.sortitionNotifications.userId, members));
    expect(stored.map((n) => n.userId).sort()).toEqual([members[0], members[1]].sort());

    await db.delete(schema.sortitionNotifications).where(orm.inArray(schema.sortitionNotifications.userId, members));
  });
});

describe.skipIf(!hasDatabase)('participation points', () => {
  it('credits an award once, holds points only if they are there, and decides a redemption once', async () => {
    const { db, schema, orm, userRepo, pointsRepo } = await load();
    const user = await userRepo.registerUser(account(`${tag}t`), consent, activity);
    createdUserIds.push(user.id);
    const award = { userId: user.id, points: 100, actionKey: 'test_award', refType: 'test', refId: 1, note: null };
    expect(await pointsRepo.credit(award)).toBe(true);
    expect(await pointsRepo.credit(award)).toBe(false);
    expect((await pointsRepo.getSummary(user.id, 10)).balance).toBe(100);

    // Two requests for 60 of 100 points: one is held, the other refused.
    const held = await Promise.all([pointsRepo.holdForRedemption(user.id, 60, 0.6), pointsRepo.holdForRedemption(user.id, 60, 0.6)]);
    expect(held.filter((id) => id !== null)).toHaveLength(1);
    expect((await pointsRepo.getSummary(user.id, 10)).balance).toBe(40);
    const id = held.find((x) => x !== null)!;

    // Rejected twice: refunded once.
    expect(await pointsRepo.rejectRedemption(id)).toBe(true);
    expect(await pointsRepo.rejectRedemption(id)).toBe(false);
    expect(await pointsRepo.payRedemption(id)).toBe(false);
    expect((await pointsRepo.getSummary(user.id, 10)).balance).toBe(100);

    // Paid twice: one payout in the treasury ledger.
    const second = (await pointsRepo.holdForRedemption(user.id, 50, 0.5))!;
    expect(await pointsRepo.approveRedemption(second)).toBe(true);
    expect(await pointsRepo.approveRedemption(second)).toBe(false);
    expect(await pointsRepo.payRedemption(second)).toBe(true);
    expect(await pointsRepo.payRedemption(second)).toBe(false);
    expect(await pointsRepo.rejectRedemption(second)).toBe(false);
    const payouts = await db.select().from(schema.treasuryLedger).where(orm.and(orm.eq(schema.treasuryLedger.refType, 'redemption'), orm.eq(schema.treasuryLedger.refId, second)));
    expect(payouts).toHaveLength(1);
    expect((await pointsRepo.getSummary(user.id, 10)).balance).toBe(50);

    await db.delete(schema.treasuryLedger).where(orm.eq(schema.treasuryLedger.refId, second));
    await db.delete(schema.pointRedemptions).where(orm.eq(schema.pointRedemptions.userId, user.id));
    await db.delete(schema.pointTransactions).where(orm.eq(schema.pointTransactions.userId, user.id));
    await db.delete(schema.pointBalances).where(orm.eq(schema.pointBalances.userId, user.id));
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
