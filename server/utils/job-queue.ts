/**
 * Job Queue for Async Tasks
 * 
 * Simple Postgres-based job queue for async tasks like:
 * - LLM proposal structuring
 * - Notification delivery
 * - Sortition body creation
 * - Democracy score recalculation
 * 
 * Design: Postgres-based (no Redis/BullMQ) to avoid premature complexity.
 * Jobs are stored in a jobs table and processed by a worker loop.
 * 
 * Job states: pending → processing → completed | failed
 * A failed job is retried after a growing delay (max 3 retries). A job whose
 * instance died while processing it is taken again after 30 minutes.
 */

import { jobRepo } from '../storage';
import type { StoredJob } from '../storage/jobs';
import { logger } from './logger';

// ─── Types ──────────────────────────────────────────────────────────────────

export type JobType =
  | 'structure_proposal'    // LLM proposal structuring
  | 'send_notification'     // Notification delivery
  | 'create_sortition'      // Sortition body creation
  | 'recalculate_score'     // Democracy score recalculation
  | 'cleanup_expired'       // Cleanup expired sessions/votes
  | 'sortition_timeout'     // Sortition deadline sweep & completion
  | 'phase_auto_advance'    // Advance proposals past expired phase deadlines
  | 'conference_reminder'   // "Starts soon" fan-out for scheduled meetings
  | 'refresh_final_text'    // Live re-merge of the AI final text during deliberation
  | 'send_email'            // One optional notification email to one member
  | 'send_juror_email'      // "You were drawn by lot" — always sent, ignores preferences
  | 'chain_anchor'          // Publish vote-chain head hashes to the external anchor repo
  | 'removal_vote_sweep'    // Settle member-removal votes past their deadline
  | 'discord_closing_sweep'; // "Vote closes soon" posts to connected Discord channels

export interface JobPayload {
  type: JobType;
  data: Record<string, any>;
  priority?: 'low' | 'normal' | 'high';
  retryCount?: number;
  maxRetries?: number;
}

export interface Job {
  id: string;
  type: JobType;
  payload: JobPayload;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  error?: string;
  retryCount: number;
  maxRetries: number;
}

// ─── Job Queue ───────────────────────────────────────────────────────────────

/**
 * Enqueue a job for async processing.
 *
 * @param payload - Job payload with type and data
 * @returns Job ID for tracking
 */
export async function enqueueJob(payload: JobPayload): Promise<string> {
  const id = generateJobId();
  await jobRepo.enqueue({
    id,
    type: payload.type,
    payload,
    priority: payload.priority || 'normal',
    maxRetries: payload.maxRetries ?? 3,
  });
  return id;
}

/** Enqueue many jobs in as few statements as possible. */
export async function enqueueJobs(payloads: JobPayload[]): Promise<void> {
  await jobRepo.enqueueMany(payloads.map((payload) => ({
    id: generateJobId(),
    type: payload.type,
    payload,
    priority: payload.priority || 'normal',
    maxRetries: payload.maxRetries ?? 3,
  })));
}

function toJob(row: StoredJob): Job {
  return {
    id: row.id,
    type: row.type as JobType,
    payload: row.payload as JobPayload,
    status: row.status as Job['status'],
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    error: row.error ?? undefined,
    retryCount: row.retryCount,
    maxRetries: row.maxRetries,
  };
}

/**
 * Take the next job that is due (high > normal > low, then oldest first).
 * Safe with several instances polling: see JobRepository.claimNext.
 */
export async function getNextJob(): Promise<Job | null> {
  const row = await jobRepo.claimNext();
  return row ? toJob(row) : null;
}

/** Mark a job as completed. */
export async function completeJob(jobId: string, result?: any): Promise<void> {
  await jobRepo.complete(jobId, result);
}

/**
 * Mark a job as failed. With retries left it is tried again after a delay
 * that grows with each attempt (30 s, 2 min, 8 min).
 */
export async function failJob(jobId: string, error: string, retry: boolean = true): Promise<void> {
  await jobRepo.fail(jobId, error, retry);
}

/** Get a job by ID. */
export async function getJob(jobId: string): Promise<Job | null> {
  const row = await jobRepo.get(jobId);
  return row ? toJob(row) : null;
}

/** Get all pending jobs (for monitoring). */
export async function getPendingJobs(): Promise<Job[]> {
  return (await jobRepo.listByStatus('pending')).map(toJob);
}

/** Get all failed jobs (for monitoring/retry). */
export async function getFailedJobs(): Promise<Job[]> {
  return (await jobRepo.listByStatus('failed')).map(toJob);
}

/** Retry all failed jobs. */
export async function retryFailedJobs(): Promise<number> {
  return jobRepo.retryFailed();
}

/** Delete finished jobs older than `days`. Called by the daily retention sweep. */
export async function cleanupOldJobs(days: number = 7): Promise<number> {
  return jobRepo.deleteFinishedOlderThan(days);
}

// ─── Worker ──────────────────────────────────────────────────────────────────

/**
 * Job handler function signature.
 */
export type JobHandler = (payload: JobPayload) => Promise<any>;

const handlers: Map<JobType, JobHandler> = new Map();

/** Register a job handler for a specific job type. */
export function registerHandler(type: JobType, handler: JobHandler): void {
  handlers.set(type, handler);
}

/**
 * Process the next pending job.
 *
 * Returns true if a job was processed, false if no pending jobs.
 */
export async function processNextJob(): Promise<boolean> {
  const job = await getNextJob();
  if (!job) return false;

  try {
    const handler = handlers.get(job.type);
    if (!handler) {
      throw new Error(`No handler registered for job type: ${job.type}`);
    }
    await handler(job.payload);
    await completeJob(job.id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const state = await jobRepo.fail(job.id, message);
    // The payload is not logged: it can hold a member's id or a notice text.
    logger.warn(`job ${job.type} failed (${state === 'pending' ? `will retry, attempt ${job.retryCount + 1} of ${job.maxRetries}` : 'no retries left'}): ${message}`, { jobId: job.id, type: job.type });
  }
  return true; // a failed job still counts as processed
}

/** Jobs handled in one pass before yielding, so one busy pass cannot starve the process. */
const MAX_JOBS_PER_PASS = 100;

/**
 * Start the job worker.
 *
 * Every `intervalMs` it drains the queue: it keeps taking jobs until none is
 * due (or MAX_JOBS_PER_PASS is reached). Passes never overlap, so a slow job
 * does not start a second worker on the same instance.
 *
 * Returns a function that stops the worker and resolves once the job in
 * hand, if any, has finished.
 */
export function startWorker(intervalMs: number = 5000): () => Promise<void> {
  let stopped = false;
  let pass: Promise<void> | null = null;

  const drain = async () => {
    for (let handled = 0; handled < MAX_JOBS_PER_PASS && !stopped; handled += 1) {
      if (!await processNextJob()) return;
    }
  };

  const interval = setInterval(() => {
    if (pass || stopped) return;
    pass = drain()
      .catch((error) => logger.error(`job worker pass failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => { pass = null; });
  }, intervalMs);

  return async () => {
    stopped = true;
    clearInterval(interval);
    if (pass) await pass;
  };
}

/**
 * Generate a unique job ID.
 */
function generateJobId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ─── Convenience Functions ──────────────────────────────────────────────────

/**
 * Enqueue a proposal structuring job.
 */
export async function enqueueStructureProposal(
  proposalId: number,
  question: string,
  solution: string,
): Promise<string> {
  return enqueueJob({
    type: 'structure_proposal',
    data: { proposalId, question, solution },
    priority: 'normal',
  });
}

/**
 * Enqueue a notification job.
 */
export async function enqueueNotification(
  userId: number,
  type: string,
  message: string,
  data?: Record<string, any>,
): Promise<string> {
  return enqueueJob({
    type: 'send_notification',
    data: { userId, type, message, ...data },
    priority: 'low',
  });
}

/**
 * Enqueue a sortition creation job. The handler reads the jury's size, mode
 * and response time from the community's settings at draw time.
 */
export async function enqueueCreateSortition(
  communityId: number,
  proposalId?: number,
  purpose: string = 'text_synthesis',
): Promise<string> {
  return enqueueJob({
    type: 'create_sortition',
    data: { communityId, proposalId, purpose },
    priority: 'high',
  });
}

/**
 * Enqueue a self-governance score recalculation job.
 */
export async function enqueueRecalculateScore(
  communityId: number,
): Promise<string> {
  return enqueueJob({
    type: 'recalculate_score',
    data: { communityId },
    priority: 'low',
  });
}

/**
 * Enqueue a sortition timeout sweep job.
 * Sweeps all active sortition bodies, checks deadlines, replaces
 * non-responders, and completes bodies that have timed out.
 */
export async function enqueueSortitionTimeout(): Promise<string> {
  return enqueueJob({
    type: 'sortition_timeout',
    data: {},
    priority: 'normal',
  });
}
