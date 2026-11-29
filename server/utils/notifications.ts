/**
 * Sortition Notification System
 * 
 * Creates and manages notifications for sortition lifecycle events:
 * - sortition_assigned: User selected for a sortition body
 * - sortition_deadline: Deadline approaching for sortition response
 * - sortition_reminder: Reminder to complete sortition assignment
 * - proposal_advanced: Proposal moved to next stage
 * - amendment_ready: Amendments ready for review
 * - vote_started: Voting opened on a proposal
 */

import { z } from 'zod';
import { amendmentRepo, communityRepo, notificationRepo, proposalRepo, sortitionRepo } from '../storage';
import type { NotificationPreferenceChanges, NotificationPreferenceRow } from '../storage/notifications';
import { createHash } from 'node:crypto';
import { notificationBus } from './notification-bus';
import { pushToUsers } from './push-client';
import { enqueueJurorEmail, enqueueOptionalEmails, type OptionalTemplate } from './email-service';
import { emailCategoryForNotification } from '@shared/email-categories';

// ─── Notification Types ─────────────────────────────────────────────────────

export type NotificationType =
  | 'sortition_assigned'
  | 'sortition_deadline'
  | 'sortition_reminder'
  | 'proposal_advanced'
  | 'amendment_ready'
  | 'vote_started'
  | 'conference_scheduled'
  | 'conference_starting'
  | 'sortition_room_opened'
  | 'new_proposal'
  | 'new_media'
  | 'file_lost'
  | 'deliberation_reminder'
  | 'community_invite'
  // A reply to a topic you started in a community forum. Only the topic's
  // author is told, and only about their own topic: a forum that notifies
  // every participant on every message teaches people to switch the bell off.
  | 'forum_reply'
  // Removed from a community, or a vote on removing someone opened/closed.
  | 'community_membership'
  // Platform-wide announcement: a change to how the platform itself works,
  // addressed to every member rather than to a proposal or a body.
  | 'platform_update';

interface CreateNotificationParams {
  userId: number;
  type: NotificationType;
  title: string;
  message?: string;
  sortitionBodyId?: number;
  proposalId?: number;
  communityId?: number;
  actionUrl?: string;
}

// ─── Core: Create Notification ──────────────────────────────────────────────

export async function createNotification(params: CreateNotificationParams): Promise<void> {
  const { userId, ...notice } = params;
  await createNotifications([userId], notice);
}

type Notice = Omit<CreateNotificationParams, 'userId'>;

/**
 * Tell many members the same thing.
 *
 * The work is done in batches, not member by member: one read of everyone's
 * preferences, one insert per 500 notices, one lookup of everyone's devices,
 * one insert per 500 queued emails. A notice to a community of five thousand
 * is a few dozen statements, where it used to be over twenty thousand run
 * one after another.
 *
 * Returns how many members were notified (those who have not switched this
 * kind of notice off).
 */
export async function createNotifications(userIds: number[], notice: Notice): Promise<number> {
  const unique = Array.from(new Set(userIds));
  if (unique.length === 0) return 0;

  const preferences = await notificationRepo.preferencesOf(unique);
  const recipients = unique.filter((userId) => {
    const row = preferences.get(userId);
    return !row || isNotificationEnabled(toPreferences(row), notice.type);
  });
  if (recipients.length === 0) return 0;

  const common = {
    type: notice.type,
    title: notice.title,
    message: notice.message ?? null,
    sortitionBodyId: notice.sortitionBodyId ?? null,
    proposalId: notice.proposalId ?? null,
    communityId: notice.communityId ?? null,
    actionUrl: notice.actionUrl ?? null,
  };
  await notificationRepo.insertMany(recipients.map((userId) => ({ userId, ...common })));

  announce(recipients, notice);
  return recipients.length;
}

/**
 * Everything that follows a stored notice: the live bell, Web Push, and the
 * email twin. None of it may fail the notice itself.
 */
function announce(recipients: number[], notice: Notice): void {
  const createdAt = new Date().toISOString();
  for (const userId of recipients) {
    notificationBus.publish({
      userId,
      type: notice.type,
      title: notice.title,
      message: notice.message ?? null,
      sortitionBodyId: notice.sortitionBodyId ?? null,
      proposalId: notice.proposalId ?? null,
      communityId: notice.communityId ?? null,
      actionUrl: notice.actionUrl ?? null,
      createdAt,
    });
  }

  // Web Push, so opted-in browsers get an OS notification with the tab
  // closed. A no-op without VAPID keys or subscriptions.
  void pushToUsers(recipients, {
    title: notice.title,
    body: notice.message ?? '',
    url: notice.actionUrl ?? '/notifications',
    tag: `mazi-${notice.type}-${notice.proposalId ?? notice.sortitionBodyId ?? 'x'}`,
  });

  void queueEmailsFor(recipients, notice);
}

// ─── Email fan-out ──────────────────────────────────────────────────────────

const EMAIL_TEMPLATE_FOR: Readonly<Record<string, OptionalTemplate>> = {
  new_proposal: 'community_proposal',
  vote_started: 'voting_open',
  proposal_advanced: 'proposal_update',
  amendment_ready: 'proposal_update',
  deliberation_reminder: 'proposal_update',
};

/**
 * Queue the email twin of an in-app notification, if this type has one.
 *
 * Reached only after the in-app preference gate above, deliberately: a member
 * who switched a notification type off should not keep receiving it by mail.
 * The email-specific switches in /notifications/settings narrow further from
 * there — they never widen.
 *
 * Nothing is decided here beyond "is there an email for this type at all".
 * Whether the member wants it is re-read by the worker at send time.
 */
async function queueEmailsFor(recipients: number[], notice: Notice): Promise<void> {
  const category = emailCategoryForNotification(notice.type);
  const template = EMAIL_TEMPLATE_FOR[notice.type];
  if (!category || !template) return;

  try {
    // Same member, same subject, same wording, same day → one email. The
    // amendment fan-out rolls a single row forward for a whole day and the
    // phase sweep runs on a timer; without a day bucket in the key, a busy
    // proposal would mail its community on every pass.
    const subjectId = notice.proposalId ?? notice.sortitionBodyId ?? 0;
    const titleFingerprint = createHash('sha256')
      .update(notice.title)
      .digest('hex')
      .slice(0, 12);
    const day = new Date().toISOString().slice(0, 10);

    await enqueueOptionalEmails(recipients.map((userId) => ({
      userId,
      template,
      category,
      idempotencyKey: `${notice.type}:${userId}:${subjectId}:${titleFingerprint}:${day}`,
      subjectLine: notice.message?.trim() || notice.title,
      actionPath: notice.actionUrl ?? '/notifications',
      updateLine: notice.title,
    })));
  } catch {
    // An email that could not be queued must never take the in-app
    // notification down with it — the bell is the primary channel.
  }
}

// ─── Batch: Notify Community of New Proposal ────────────────────────────────

export async function notifyNewProposal(
  proposalId: number,
  communityId: number,
  proposalQuestion: string,
  authorUserId: number,
  opts: { kind?: string | null; collecting?: boolean } = {},
): Promise<number> {
  // Also into the community's Discord channel, if it has one. Never awaited.
  void import('./discord').then((d) => d.announceNewProposal(proposalId, { collecting: opts.collecting })).catch(() => {});
  const members = (await communityRepo.memberUserIds(communityId)).filter((id) => id !== authorUserId);
  const short = proposalQuestion.length > 120
    ? proposalQuestion.slice(0, 117) + '…'
    : proposalQuestion;
  return createNotifications(members, {
    type: 'new_proposal',
    // An election or a poll opening its list asks members to add to it.
    title: opts.collecting && opts.kind === 'election'
      ? 'Άνοιξαν οι υποψηφιότητες — δηλώστε ή προτείνετε'
      : opts.collecting && opts.kind === 'poll'
        ? 'Νέα δημοσκόπηση — προτείνετε απαντήσεις'
        : 'Νέα πρόταση στην κοινότητά σου',
    message: short,
    proposalId,
    communityId,
    actionUrl: `/proposals/${proposalId}`,
  });
}

// ─── Batch: Notify Community of New Media on a Proposal ─────────────────────

export async function notifyNewMedia(
  proposalId: number,
  communityId: number,
  kind: 'podcast' | 'video' | 'document',
  uploaderUserId: number,
  proposalQuestion: string,
): Promise<number> {
  const members = (await communityRepo.memberUserIds(communityId)).filter((id) => id !== uploaderUserId);
  const label = kind === 'podcast' ? 'podcast' : kind === 'video' ? 'βίντεο' : 'έγγραφο';
  const short = proposalQuestion.length > 100
    ? proposalQuestion.slice(0, 97) + '…'
    : proposalQuestion;
  return createNotifications(members, {
    type: 'new_media',
    title: `Νέο ${label} σε πρόταση`,
    message: short,
    proposalId,
    communityId,
    actionUrl: `/proposals/${proposalId}`,
  });
}

// ─── Personal: Notify uploader their file was lost ──────────────────────────

export async function notifyFileLost(
  uploaderId: number,
  proposalId: number,
  kind: 'podcast' | 'video' | 'document',
): Promise<void> {
  const label = kind === 'podcast' ? 'podcast' : kind === 'video' ? 'βίντεο' : 'έγγραφο';
  await createNotification({
    userId: uploaderId,
    type: 'file_lost',
    title: `Το αρχείο ${label} σας χάθηκε`,
    message: 'Το αρχείο σας δεν βρέθηκε στον διακομιστή (πιθανώς λόγω επανεκκίνησης). Παρακαλώ ανεβάστε ξανά.',
    proposalId,
    actionUrl: `/proposals/${proposalId}`,
  });
}

// ─── Batch: Notify Sortition Members ────────────────────────────────────────

/**
 * Where a drawn member acts. A jury writing a final text works on the
 * proposal's jury page; any other body opens on its ceremony page, which
 * shows who was drawn and links each member to their assignment.
 * (`/sortition/:id` is the scoring page and takes an assignment id, not a
 * body id.)
 */
function sortitionActionUrl(bodyId: number, proposalId: number | null, purpose: unknown): string {
  return proposalId && purpose === 'text_synthesis'
    ? `/proposals/${proposalId}/sortition`
    : `/sortition/${bodyId}/ceremony`;
}

export async function notifySortitionMembers(
  bodyId: number,
  communityId: number,
  proposalId: number | null,
  responseHours: number
): Promise<number> {
  const [seats, body, community] = await Promise.all([
    sortitionRepo.getSortitionMembers(bodyId),
    sortitionRepo.getSortitionBody(bodyId),
    communityRepo.getCommunity(communityId),
  ]);
  const purpose = body?.purpose;
  const writesText = !!proposalId && purpose === 'text_synthesis';
  const actionUrl = sortitionActionUrl(bodyId, proposalId, purpose);

  // Plain text for the email's body; the address is read when it is sent.
  const communityName = community?.name ?? undefined;
  const subjectLine = writesText && proposalId ? (await proposalRepo.getProposal(proposalId))?.question ?? undefined : undefined;

  let notified = 0;

  for (const { userId } of seats) {
    // The email goes out whatever the member's preferences, including the
    // in-app switch createNotification() honours below: being drawn has a
    // deadline, and a juror nobody reaches cannot write the text.
    try {
      await enqueueJurorEmail({
        userId,
        idempotencyKey: `sortition_assigned:${bodyId}:${userId}`,
        writesText,
        responseHours,
        actionPath: actionUrl,
        subjectLine,
        communityName,
      });
    } catch (err: any) {
      console.warn(`[sortition] could not queue the juror email for user ${userId} (body ${bodyId}): ${err?.message}`);
    }
    await createNotification({
      userId,
      type: 'sortition_assigned',
      title: writesText ? 'Κληρωθήκατε να γράψετε ένα τελικό κείμενο' : 'Κληρωθήκατε σε κληρωτό σώμα',
      message: writesText
        ? `Κληρωθήκατε στο σώμα που γράφει το τελικό κείμενο μιας πρότασης. Έχετε ${responseHours} ώρες. Αν δεν υποβληθεί κείμενο, το συνθέτει αυτόματα η πλατφόρμα.`
        : `Κληρωθήκατε σε κληρωτό σώμα της κοινότητας. Έχετε ${responseHours} ώρες για να απαντήσετε.`,
      sortitionBodyId: bodyId,
      proposalId: proposalId || undefined,
      communityId,
      actionUrl,
    });
    notified++;
  }

  return notified;
}

// ─── Batch: Notify Community of Proposal Advancement ────────────────────────

export async function notifyProposalAdvanced(
  proposalId: number,
  communityId: number,
  newStatus: string,
  proposalTitle: string
): Promise<number> {
  if (newStatus === 'decided') {
    void import('./discord').then((d) => d.announceDecided(proposalId)).catch(() => {});
  }
  const members = await communityRepo.memberUserIds(communityId);

  const short = proposalTitle.length > 100 ? proposalTitle.slice(0, 97) + '…' : proposalTitle;
  // Member-facing stage announcements — only stages where members act or
  // learn an outcome get a tailored message.
  const stageMessage: Record<string, { title: string; message: string }> = {
    community_signal: {
      title: 'Σήμα κοινότητας — ψηφίστε τροπολογίες',
      message: `Ψηφίστε ⬆/⬇ στις τροπολογίες της πρότασης «${short}».`,
    },
    decided: {
      title: 'Η πρόταση ολοκληρώθηκε',
      message: `Η ψηφοφορία για την πρόταση «${short}» ολοκληρώθηκε — δείτε το αποτέλεσμα.`,
    },
  };
  const text = stageMessage[newStatus] ?? {
    title: 'Η πρόταση προχώρησε',
    message: `Η πρόταση «${short}» πέρασε σε νέο στάδιο.`,
  };

  return createNotifications(members, {
    type: 'proposal_advanced',
    title: text.title,
    message: text.message,
    proposalId,
    communityId,
    actionUrl: `/proposals/${proposalId}`,
  });
}

// ─── Batch: Notify Community of New Amendment ───────────────────────────────

export async function notifyNewAmendment(
  proposalId: number,
  communityId: number,
  amendmentAuthorId: number,
  proposalQuestion: string,
): Promise<number> {
  const members = (await communityRepo.memberUserIds(communityId)).filter((id) => id !== amendmentAuthorId);
  const short = proposalQuestion.length > 100
    ? proposalQuestion.slice(0, 97) + '…'
    : proposalQuestion;

  // One row per member per proposal per day, not one per amendment. A single
  // busy proposal used to emit a notification to every member for every
  // amendment — 409 of them in one morning here — which buries everything
  // else in the bell and trains people to ignore it.
  const n = Math.max(1, await amendmentRepo.countRecent(proposalId, 24));
  const title = n > 1
    ? `${n} νέες τροπολογίες σε πρόταση`
    : 'Νέα τροπολογία σε πρόταση';
  const actionUrl = `/proposals/${proposalId}`;

  // Members who already have today's entry get it rolled forward, in one
  // statement; the bell is told, nothing else is sent again.
  const rolled = await notificationRepo.rollForwardRecent({ userIds: members, type: 'amendment_ready', proposalId, title, message: short });
  const createdAt = new Date().toISOString();
  for (const userId of rolled) {
    notificationBus.publish({
      userId, type: 'amendment_ready', title, message: short,
      sortitionBodyId: null, proposalId, communityId, actionUrl, createdAt,
    });
  }

  const already = new Set(rolled);
  const fresh = await createNotifications(members.filter((id) => !already.has(id)), {
    type: 'amendment_ready',
    title,
    message: short,
    proposalId,
    communityId,
    actionUrl,
  });
  return rolled.length + fresh;
}

// ─── Batch: Notify Vote Started ─────────────────────────────────────────────

/** Say what opened: an election or a poll is not "a proposal". */
function voteStartedText(title: string, kind?: string | null): { title: string; message: string } {
  switch (kind) {
    case 'election':
      return { title: 'Ξεκίνησε εκλογή', message: `Η εκλογή «${title}» είναι ανοιχτή — δώστε την ψήφο σας!` };
    case 'poll':
      return { title: 'Νέα δημοσκόπηση', message: `Η δημοσκόπηση «${title}» είναι ανοιχτή — πείτε τη γνώμη σας!` };
    case 'statute':
      return { title: 'Ξεκίνησε ψηφοφορία', message: `Η ψηφοφορία για το «${title}» είναι ανοιχτή — δώστε την ψήφο σας!` };
    default:
      return { title: 'Ξεκίνησε ψηφοφορία', message: `Η ψηφοφορία για την πρόταση «${title}» είναι ανοιχτή — δώστε την ψήφο σας!` };
  }
}

export async function notifyVoteStarted(
  proposalId: number,
  communityId: number,
  proposalTitle: string,
  kind?: string | null,
): Promise<number> {
  void import('./discord').then((d) => d.announceVoteStarted(proposalId)).catch(() => {});
  return createNotifications(await communityRepo.memberUserIds(communityId), {
    type: 'vote_started',
    ...voteStartedText(proposalTitle.length > 100 ? proposalTitle.slice(0, 97) + '…' : proposalTitle, kind),
    proposalId,
    communityId,
    actionUrl: `/proposals/${proposalId}`,
  });
}

// ─── Deadline Reminder ──────────────────────────────────────────────────────

/**
 * True if this user already got this notification type for this subject.
 * The sweep runs on a timer, so without this every pass would re-notify —
 * one reminder per deadline, not one every ten minutes.
 */
async function alreadyReminded(
  userId: number,
  type: NotificationType,
  subject: { proposalId?: number; sortitionBodyId?: number },
): Promise<boolean> {
  return notificationRepo.hasRecent(userId, type, subject);
}

/**
 * Remind proposal authors who still have amendments they have not judged.
 * An unjudged amendment is dropped by the merge, so silence here means the
 * vote opens on text the deliberation never touched — the failure is silent
 * unless we say something before the deadline.
 */
async function remindAuthorsOfPendingAmendments(): Promise<number> {
  const rows = await amendmentRepo.listAuthorsWithUnjudgedNearDeadline(12);

  let reminded = 0;
  for (const row of rows) {
    const { proposalId, authorId } = row;
    if (await alreadyReminded(authorId, 'deliberation_reminder', { proposalId })) continue;
    const pending = Number(row.pending);
    await createNotification({
      userId: authorId,
      type: 'deliberation_reminder',
      title: 'Εκκρεμούν τροπολογίες στην πρότασή σας',
      message:
        `${pending} ${pending === 1 ? 'τροπολογία δεν έχει κριθεί' : 'τροπολογίες δεν έχουν κριθεί'}. `
        + 'Όσες δεν αποδεχτείτε δεν θα ενσωματωθούν στο τελικό κείμενο. '
        + 'Η συνδιαμόρφωση κλείνει σε λιγότερο από 12 ώρες.',
      proposalId,
      communityId: row.communityId || undefined,
      actionUrl: `/proposals/${proposalId}/amendments/review`,
    });
    reminded++;
  }
  return reminded;
}

export async function sendDeadlineReminders(): Promise<number> {
  const authorReminders = await remindAuthorsOfPendingAmendments();

  // Running bodies whose response deadline is less than a day away.
  const bodies = await sortitionRepo.listBodiesNearDeadline(24);

  let reminded = 0;
  for (const body of bodies) {
    const bodyId = body.id;
    for (const userId of await sortitionRepo.nonResponderIds(bodyId)) {
      if (await alreadyReminded(userId, 'sortition_reminder', { sortitionBodyId: bodyId })) continue;
      const proposalId = body.proposalId || null;
      const writesText = !!proposalId && body.purpose === 'text_synthesis';
      await createNotification({
        userId,
        type: 'sortition_reminder',
        title: 'Λήγει η προθεσμία του κληρωτού σώματος',
        message: writesText
          ? 'Απομένουν λιγότερες από 24 ώρες για να υποβληθεί το τελικό κείμενο. Αν δεν υποβληθεί, το συνθέτει αυτόματα η πλατφόρμα.'
          : 'Απομένουν λιγότερες από 24 ώρες για να απαντήσετε στο κληρωτό σώμα.',
        sortitionBodyId: bodyId,
        proposalId: proposalId ?? undefined,
        communityId: body.communityId,
        actionUrl: sortitionActionUrl(bodyId, proposalId, body.purpose),
      });
      reminded++;
    }
  }

  return reminded;
}

// ─── User Preferences ───────────────────────────────────────────────────────

interface NotificationPreferences {
  sortition_assigned: boolean;
  sortition_deadline: boolean;
  sortition_reminder: boolean;
  proposal_advanced: boolean;
  amendment_ready: boolean;
  vote_started: boolean;
  reminder_hours_before: number;
}

function toPreferences(row: NotificationPreferenceRow): NotificationPreferences {
  return {
    sortition_assigned: row.sortitionAssigned,
    sortition_deadline: row.sortitionDeadline,
    sortition_reminder: row.sortitionReminder,
    proposal_advanced: row.proposalAdvanced,
    amendment_ready: row.amendmentReady,
    vote_started: row.voteStarted,
    reminder_hours_before: row.reminderHoursBefore,
  };
}

async function getUserPreferences(userId: number): Promise<NotificationPreferences | null> {
  const row = await notificationRepo.getPreferences(userId);
  return row ? toPreferences(row) : null;
}

function isNotificationEnabled(prefs: NotificationPreferences, type: NotificationType): boolean {
  const map: Partial<Record<NotificationType, keyof NotificationPreferences>> = {
    sortition_assigned: 'sortition_assigned',
    sortition_deadline: 'sortition_deadline',
    sortition_reminder: 'sortition_reminder',
    proposal_advanced: 'proposal_advanced',
    amendment_ready: 'amendment_ready',
    vote_started: 'vote_started',
  };
  const key = map[type];
  // New notification types (conference_*, sortition_room_opened) don't have
  // a dedicated preference yet — they're on by default. A future migration
  // can add columns and an opt-out UI.
  if (!key) return true;
  return prefs[key] as boolean;
}

export async function getOrCreatePreferences(userId: number): Promise<NotificationPreferences> {
  return toPreferences(await notificationRepo.getOrCreatePreferences(userId));
}

const onOff = z.boolean().optional();

/**
 * What a member may send to change their preferences: real booleans and a
 * whole number of hours, and no other key. Anything else is refused before
 * it gets near the database.
 */
export const preferenceUpdateSchema = z.object({
  sortition_assigned: onOff,
  sortition_deadline: onOff,
  sortition_reminder: onOff,
  proposal_advanced: onOff,
  amendment_ready: onOff,
  vote_started: onOff,
  reminder_hours_before: z.number().int().min(1).max(168).optional(),
}).strict();

export type PreferenceUpdate = z.infer<typeof preferenceUpdateSchema>;

export async function updatePreferences(userId: number, updates: PreferenceUpdate): Promise<void> {
  // Parsed here as well as in the route: this function must be safe to call
  // with whatever it is handed.
  const valid = preferenceUpdateSchema.parse(updates);
  const changes: NotificationPreferenceChanges = {};
  if (valid.sortition_assigned !== undefined) changes.sortitionAssigned = valid.sortition_assigned;
  if (valid.sortition_deadline !== undefined) changes.sortitionDeadline = valid.sortition_deadline;
  if (valid.sortition_reminder !== undefined) changes.sortitionReminder = valid.sortition_reminder;
  if (valid.proposal_advanced !== undefined) changes.proposalAdvanced = valid.proposal_advanced;
  if (valid.amendment_ready !== undefined) changes.amendmentReady = valid.amendment_ready;
  if (valid.vote_started !== undefined) changes.voteStarted = valid.vote_started;
  if (valid.reminder_hours_before !== undefined) changes.reminderHoursBefore = valid.reminder_hours_before;
  await notificationRepo.updatePreferences(userId, changes);
}
