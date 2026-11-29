/**
 * Piggyback module — the platform's 2–3 questions carried by EVERY poll.
 *
 * Design rules (order-effect control + planned missingness):
 *   - module items render FIRST, before the host poll's topic is visible;
 *   - their internal order is FIXED (module_items.position), never randomized;
 *   - each respondent answers a deterministic SUBSET of the rotating pool:
 *     sha256(panelistId:poolVersion:moduleItemId) ranks the pool and the
 *     top MODULE_ITEMS_PER_RESPONDENT survive. Per-respondent (not per-poll)
 *     so a panelist's subset is stable across polls — item assignment stays
 *     orthogonal to host-poll topic, and their within-person time series on
 *     those items is unbroken;
 *   - every module answer carries the host poll's topicTag (stored on the
 *     response row) for context-effect analysis.
 *
 * At fielding time the FULL pool is materialized as is_module_item rows on
 * the poll (positions before every host item); each respondent only sees /
 * answers their assigned subset.
 */
import { createHash } from 'node:crypto';
import { panelRepo, surveyRepo } from '../storage';
import type { questionBank, ModuleItem } from '@shared/schema';

export const MODULE_ITEMS_PER_RESPONDENT = 3;
export const CURRENT_POOL_VERSION = 1;

export interface PoolEntry {
  moduleItem: ModuleItem;
  bank: typeof questionBank.$inferSelect;
}

/** The active pool for a version, in fixed module order. */
export async function loadPool(poolVersion = CURRENT_POOL_VERSION): Promise<PoolEntry[]> {
  return surveyRepo.loadModulePool(poolVersion);
}

function rank(panelistId: number, poolVersion: number, moduleItemId: number): string {
  return createHash('sha256')
    .update(`${panelistId}:${poolVersion}:${moduleItemId}`)
    .digest('hex');
}

/**
 * The module_items.id subset for one panelist (deterministic), materialized
 * into module_assignments on first touch for auditability. Returned in
 * fixed module order regardless of hash rank.
 */
export async function assignModuleSubset(
  panelistId: number,
  poolVersion = CURRENT_POOL_VERSION,
): Promise<number[]> {
  const existing = await panelRepo.getModuleAssignment(panelistId, poolVersion);
  // An empty stored assignment means the panelist was first touched while
  // the pool was empty (bank not yet seeded). Recompute instead of
  // returning it — the hash ranking is deterministic, so healing yields
  // exactly the subset they would have been assigned originally.
  if (existing && existing.length > 0) return existing;

  const pool = await loadPool(poolVersion);
  const subset = pool
    .map((p) => ({ id: p.moduleItem.id, position: p.moduleItem.position, r: rank(panelistId, poolVersion, p.moduleItem.id) }))
    .sort((a, b) => (a.r < b.r ? -1 : 1))
    .slice(0, MODULE_ITEMS_PER_RESPONDENT)
    .sort((a, b) => a.position - b.position) // restore fixed module order
    .map((x) => x.id);
  if (subset.length === 0) return subset; // pool still empty — persist nothing

  await panelRepo.saveModuleAssignment(panelistId, poolVersion, subset);
  return subset;
}

/**
 * The full module pool as survey_items rows for a poll, occupying positions
 * 0..k-1 BEFORE every host item (host items start at a higher position).
 */
export async function moduleRowsFor(pollId: number) {
  const pool = await loadPool();
  const rows = pool.map(({ bank }, i) => ({
    pollId,
    questionBankId: bank.id,
    position: i,
    text: bank.text, // canonical wording, character-identical across waves
    itemType: bank.itemType,
    options: bank.options,
    randomizeOptions: bank.randomizeOptions,
    required: true,
    isModuleItem: true,
  }));
  return { pool, rows };
}

/**
 * Open a draft poll: it goes live and receives the module items in one
 * transaction. Undefined when the poll was no longer a draft.
 */
export async function fieldPoll(pollId: number, closesAt: Date | null) {
  const { rows } = await moduleRowsFor(pollId);
  return surveyRepo.fieldPoll(pollId, rows, closesAt);
}

/**
 * Add the module items to a poll without opening it. Returns a map
 * module_items.id → created survey_items.id.
 */
export async function materializeModuleItems(pollId: number): Promise<Map<number, number>> {
  const { pool, rows } = await moduleRowsFor(pollId);
  const ids = await surveyRepo.insertItemsReturningIds(rows);
  return new Map(pool.map((entry, i) => [entry.moduleItem.id, ids[i]]));
}

/**
 * For one respondent on one poll: the survey_items.id list of their module
 * subset, in fixed module order. `moduleItemMap` is materializeModuleItems'
 * output persisted on poll items (reconstructed from questionBankId here).
 */
export async function respondentModuleItemIds(
  pollId: number,
  panelistId: number,
): Promise<number[]> {
  const subset = await assignModuleSubset(panelistId);
  if (subset.length === 0) return [];
  const pool = await loadPool();
  const bankIdByModuleId = new Map(pool.map((p) => [p.moduleItem.id, p.bank.id]));
  const wantedBankIds = subset
    .map((id) => bankIdByModuleId.get(id))
    .filter((x): x is number => typeof x === 'number');
  if (wantedBankIds.length === 0) return [];

  return surveyRepo.moduleItemIdsFor(pollId, wantedBankIds);
}
