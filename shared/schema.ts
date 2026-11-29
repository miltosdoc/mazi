/**
 * The database schema, one module per domain under ./db. This file only
 * re-exports them, so `@shared/schema` keeps meaning "the whole schema" for
 * the ORM (server/db.ts) and for every existing import.
 *
 * Import from here. Add a table to the module of the domain it belongs to;
 * a new domain is a new file under ./db plus one line below.
 */
export * from "./db/common";
export * from "./db/users";
export * from "./db/legacy-polls";
export * from "./db/communities";
export * from "./db/proposals";
export * from "./db/amendments";
export * from "./db/sortition";
export * from "./db/debate";
export * from "./db/voting";
export * from "./db/economy";
export * from "./db/platform";
export * from "./db/media";
export * from "./db/conferences";
export * from "./db/notifications";
export * from "./db/forum";
export * from "./db/moderation";
// ─── Polling module (panel, question bank, two-tier polls) ──────────────────
// Tables live in their own file to keep this one navigable; re-exported here
// so drizzle-kit and `import * as schema from '@shared/schema'` pick them up.
export * from "./polling-schema";
