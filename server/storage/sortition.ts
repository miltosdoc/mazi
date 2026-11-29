/**
 * Sortition Repository
 *
 * Handles sortition body lifecycle: create bodies, manage members, track attendance, and complete bodies.
 */

import { db } from '../db';
import { sortitionBodies, sortitionMembers, sortitionAttendance, communityMembers, users, type SortitionBody, type InsertSortitionBody, type SortitionMember, type SortitionAttendance } from '../../shared/schema';
import { eq, and, desc, inArray, sql } from 'drizzle-orm';

export class SortitionRepository {

async createSortitionBody(insertBody: InsertSortitionBody): Promise<SortitionBody> {
  const [body] = await db
    .insert(sortitionBodies)
    .values(insertBody)
    .returning();
  return body;
}

async getSortitionBody(id: number): Promise<SortitionBody | undefined> {
  const [body] = await db.select().from(sortitionBodies).where(eq(sortitionBodies.id, id));
  return body;
}

async getSortitionMembers(bodyId: number): Promise<SortitionMember[]> {
  return await db
    .select()
    .from(sortitionMembers)
    .where(eq(sortitionMembers.bodyId, bodyId));
}

async addSortitionMember(bodyId: number, userId: number): Promise<SortitionMember> {
  const [member] = await db
    .insert(sortitionMembers)
    .values({ bodyId, userId })
    .returning();
  return member;
}

async removeSortitionMember(bodyId: number, userId: number): Promise<boolean> {
  await db
    .delete(sortitionMembers)
    .where(and(eq(sortitionMembers.bodyId, bodyId), eq(sortitionMembers.userId, userId)));
  return true;
}

async updateSortitionMember(bodyId: number, userId: number, updates: Partial<SortitionMember>): Promise<SortitionMember> {
  const [member] = await db
    .update(sortitionMembers)
    .set(updates)
    .where(and(eq(sortitionMembers.bodyId, bodyId), eq(sortitionMembers.userId, userId)))
    .returning();
  if (!member) throw new Error("Sortition member not found");
  return member;
}

async completeSortitionBody(id: number): Promise<SortitionBody> {
  const [body] = await db
    .update(sortitionBodies)
    .set({ status: 'completed', completedAt: new Date() })
    .where(eq(sortitionBodies.id, id))
    .returning();
  if (!body) throw new Error("Sortition body not found");
  return body;
}

async getAttendance(proposalId: number, memberId: number): Promise<SortitionAttendance | undefined> {
  const bodyIds = await this.bodyIdsForProposal(proposalId);
  if (bodyIds.length === 0) return undefined;
  const [row] = await db
    .select()
    .from(sortitionAttendance)
    .where(and(
      inArray(sortitionAttendance.bodyId, bodyIds),
      eq(sortitionAttendance.memberId, memberId),
    ))
    .limit(1);
  return row;
}

async upsertAttendance(
  proposalId: number,
  memberId: number,
  status: 'invited' | 'accepted' | 'declined' | 'no-show' | 'completed',
  notes?: string,
): Promise<SortitionAttendance> {
  const bodyIds = await this.bodyIdsForProposal(proposalId);
  if (bodyIds.length === 0) {
    throw new Error(`No sortition body exists for proposal ${proposalId}`);
  }

  // Resolve the sortition member row → bodyId + userId.
  const [member] = await db
    .select()
    .from(sortitionMembers)
    .where(and(
      inArray(sortitionMembers.bodyId, bodyIds),
      eq(sortitionMembers.id, memberId),
    ))
    .limit(1);
  if (!member) {
    throw new Error(`Sortition member ${memberId} not found for proposal ${proposalId}`);
  }

  const now = new Date();
  const respondedAt = status === 'invited' ? null : now;
  const completedAt = status === 'completed' ? now : null;

  const existing = await db
    .select()
    .from(sortitionAttendance)
    .where(and(
      eq(sortitionAttendance.bodyId, member.bodyId),
      eq(sortitionAttendance.memberId, memberId),
    ))
    .limit(1);

  if (existing.length > 0) {
    const [updated] = await db
      .update(sortitionAttendance)
      .set({
        status,
        notes: notes ?? existing[0].notes,
        respondedAt: respondedAt ?? existing[0].respondedAt,
        completedAt: completedAt ?? existing[0].completedAt,
        updatedAt: now,
      })
      .where(eq(sortitionAttendance.id, existing[0].id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(sortitionAttendance)
    .values({
      bodyId: member.bodyId,
      memberId,
      userId: member.userId,
      status,
      invitedAt: now,
      respondedAt,
      completedAt,
      notes: notes ?? null,
    })
    .returning();
  return created;
}

private async bodyIdsForProposal(proposalId: number): Promise<number[]> {
  const rows = await db
    .select({ id: sortitionBodies.id })
    .from(sortitionBodies)
    .where(eq(sortitionBodies.proposalId, proposalId));
  return rows.map(r => r.id);
}


  /**
   * Get the attendance summary for a proposal — counts drawn from the
   * sortition_attendance records (not the scoring `responded` flag).
   * `confirmedPct` is a fraction in [0,1]; callers multiply by 100 to display.
   */
  async getAttendanceSummary(proposalId: number) {
    // getSortitionMembers is keyed by bodyId; gather across the proposal's
    // sortition bodies.
    const bodyIds = await this.bodyIdsForProposal(proposalId);
    const members = bodyIds.length > 0
      ? await db
          .select()
          .from(sortitionMembers)
          .where(inArray(sortitionMembers.bodyId, bodyIds))
      : [];
    const total = members.length;
    const records = bodyIds.length > 0
      ? await db
          .select()
          .from(sortitionAttendance)
          .where(inArray(sortitionAttendance.bodyId, bodyIds))
      : [];
    const countOf = (status: string) =>
      records.filter(r => r.status === status).length;
    const accepted = countOf('accepted');
    const declined = countOf('declined');
    const completed = countOf('completed');
    const noShow = countOf('no-show');
    // Members without an attendance row yet are still merely 'invited'.
    const invited = countOf('invited') + Math.max(0, total - records.length);
    const confirmed = accepted + completed;
    return {
      invited,
      accepted,
      declined,
      noShow,
      completed,
      total,
      confirmedPct: total > 0 ? confirmed / total : 0,
      rate: total > 0 ? confirmed / total : 0,
    };
  }

  /** One jury seat by its own id. */
  async getSortitionMemberById(memberId: number): Promise<SortitionMember | undefined> {
    const [member] = await db.select().from(sortitionMembers).where(eq(sortitionMembers.id, memberId));
    return member || undefined;
  }

  /** Every sortition body in the communities this member belongs to, newest first. */
  async getBodiesInMemberCommunities(userId: number): Promise<SortitionBody[]> {
    const memberships = await db
      .select({ communityId: communityMembers.communityId })
      .from(communityMembers)
      .where(eq(communityMembers.userId, userId));
    if (memberships.length === 0) return [];
    return db
      .select()
      .from(sortitionBodies)
      .where(inArray(sortitionBodies.communityId, memberships.map((m) => m.communityId)))
      .orderBy(desc(sortitionBodies.createdAt));
  }

  /** Whether this member holds a seat on this jury. */
  async isSortitionMember(bodyId: number, userId: number): Promise<boolean> {
    const [row] = await db
      .select({ id: sortitionMembers.id })
      .from(sortitionMembers)
      .where(and(eq(sortitionMembers.bodyId, bodyId), eq(sortitionMembers.userId, userId)));
    return !!row;
  }

  /** Every sortition body of one community, newest first. */
  async listBodiesForCommunity(communityId: number): Promise<SortitionBody[]> {
    return db
      .select()
      .from(sortitionBodies)
      .where(eq(sortitionBodies.communityId, communityId))
      .orderBy(desc(sortitionBodies.createdAt));
  }

  /** The sortition bodies drawn for one proposal, newest first. */
  async listBodiesForProposal(proposalId: number): Promise<SortitionBody[]> {
    return db
      .select()
      .from(sortitionBodies)
      .where(eq(sortitionBodies.proposalId, proposalId))
      .orderBy(desc(sortitionBodies.createdAt));
  }

  /** This member's seat on any of the proposal's bodies, if they hold one. */
  async findSeatForProposal(proposalId: number, userId: number): Promise<SortitionMember | undefined> {
    const [row] = await db
      .select({ member: sortitionMembers })
      .from(sortitionMembers)
      .innerJoin(sortitionBodies, eq(sortitionBodies.id, sortitionMembers.bodyId))
      .where(and(eq(sortitionBodies.proposalId, proposalId), eq(sortitionMembers.userId, userId)))
      .limit(1);
    return row?.member;
  }

  /** A body's seats with each holder's public profile. */
  async listSeatsWithProfile(bodyId: number) {
    return db
      .select({
        memberId: sortitionMembers.id,
        userId: sortitionMembers.userId,
        responded: sortitionMembers.responded,
        scoredAt: sortitionMembers.scoredAt,
        username: users.username,
        name: users.name,
        profilePicture: users.profilePicture,
      })
      .from(sortitionMembers)
      .innerJoin(users, eq(users.id, sortitionMembers.userId))
      .where(eq(sortitionMembers.bodyId, bodyId));
  }

  /**
   * Record a draw: the body and every seat on it, in one transaction. A body
   * with only some of its seats would be a jury nobody drew.
   */
  async createBodyWithMembers(insertBody: InsertSortitionBody, userIds: number[]): Promise<SortitionBody> {
    return db.transaction(async (tx) => {
      const [body] = await tx.insert(sortitionBodies).values(insertBody).returning();
      if (userIds.length > 0) {
        await tx.insert(sortitionMembers).values(userIds.map((userId) => ({ bodyId: body.id, userId })));
      }
      return body;
    });
  }

  /** How many seats on this body have not answered yet. */
  async countNonResponders(bodyId: number): Promise<number> {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(sortitionMembers)
      .where(and(eq(sortitionMembers.bodyId, bodyId), eq(sortitionMembers.responded, false)));
    return row?.count ?? 0;
  }

  /** Move the moment the response clock started; the deadline is derived from it. */
  async setSelectedAt(bodyId: number, selectedAt: Date): Promise<void> {
    await db.update(sortitionBodies).set({ selectedAt }).where(eq(sortitionBodies.id, bodyId));
  }

  /** Everyone currently seated on a running body of this community: they sit out the next draw. */
  async activeSeatHolderIds(communityId: number): Promise<Set<number>> {
    const rows = await db
      .select({ userId: sortitionMembers.userId })
      .from(sortitionMembers)
      .innerJoin(sortitionBodies, eq(sortitionBodies.id, sortitionMembers.bodyId))
      .where(and(eq(sortitionBodies.communityId, communityId), inArray(sortitionBodies.status, ['selecting', 'active'])));
    return new Set(rows.map((r) => r.userId));
  }

  /** Close every running body of one purpose for a proposal. Returns the ids it closed. */
  async completeRunningBodies(proposalId: number, purpose: string): Promise<number[]> {
    const closed = await db
      .update(sortitionBodies)
      .set({ status: 'completed', completedAt: new Date() })
      .where(and(
        eq(sortitionBodies.proposalId, proposalId),
        eq(sortitionBodies.purpose, purpose),
        inArray(sortitionBodies.status, ['selecting', 'active']),
      ))
      .returning({ id: sortitionBodies.id });
    return closed.map((b) => b.id);
  }

  /** Every body currently waiting on its members, across all communities. */
  async listActiveBodies(): Promise<SortitionBody[]> {
    return db.select().from(sortitionBodies).where(eq(sortitionBodies.status, 'active'));
  }

  /** Running bodies whose response deadline falls within the next `hours`. */
  async listBodiesNearDeadline(hours: number): Promise<SortitionBody[]> {
    return db.select().from(sortitionBodies).where(and(
      eq(sortitionBodies.status, 'active'),
      sql`${sortitionBodies.selectedAt} IS NOT NULL`,
      sql`${sortitionBodies.selectedAt} + make_interval(hours => ${sortitionBodies.responseHours}) > now()`,
      sql`${sortitionBodies.selectedAt} + make_interval(hours => ${sortitionBodies.responseHours}) < now() + make_interval(hours => ${hours})`,
    ));
  }

  /** Who on this body has not answered yet. */
  async nonResponderIds(bodyId: number): Promise<number[]> {
    const rows = await db.select({ userId: sortitionMembers.userId }).from(sortitionMembers)
      .where(and(eq(sortitionMembers.bodyId, bodyId), eq(sortitionMembers.responded, false)));
    return rows.map((r) => r.userId);
  }
}
