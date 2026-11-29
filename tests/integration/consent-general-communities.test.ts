/**
 * Mazi serves any kind of community, so its consent text must not describe
 * itself as a political platform or ask members to agree to an identity
 * check nobody is offered — and the server must not run that check unless an
 * operator has switched it on.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { CONSENT_TEXT, CURRENT_CONSENT_VERSION } from '../../shared/consent';

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('consent text for general communities', () => {
  it('asks consent for special-category data without calling everything political opinion', () => {
    expect(CONSENT_TEXT.en).toMatch(/special-category data/);
    expect(CONSENT_TEXT.en).toMatch(/Depending on the community/);
    expect(CONSENT_TEXT.en).not.toMatch(/Processing of my political opinions/);
    expect(CONSENT_TEXT.el).toMatch(/Ανάλογα με την κοινότητα/);
    expect(CONSENT_TEXT.el).not.toMatch(/των πολιτικών μου απόψεων/);
  });

  it('does not ask members to agree to Gov.gr identification', () => {
    expect(CONSENT_TEXT.en).not.toMatch(/Gov\.gr|AFM/);
    expect(CONSENT_TEXT.el).not.toMatch(/Gov\.gr|ΑΦΜ/);
  });

  it('keeps both languages to the same structure: heading, lead-in, two items, two paragraphs', () => {
    for (const text of [CONSENT_TEXT.el, CONSENT_TEXT.en]) {
      const blocks = text.split('\n\n');
      expect(blocks).toHaveLength(5);
      expect(blocks[2].split('\n')).toHaveLength(2);
    }
  });

  it('has a migration that re-prompts for the current version', () => {
    const migration = read('migrations/0067_consent_general_communities.sql');
    expect(migration).toContain(`'${CURRENT_CONSENT_VERSION}'`);
    expect(migration).toMatch(/SET "requires_consent" = true/);
  });
});

describe('Gov.gr verification is off unless switched on', () => {
  const users = read('server/routers/users.ts');

  it('guards the upload and the challenge behind GOVGR_VERIFICATION', () => {
    expect(users).toMatch(/process\.env\.GOVGR_VERIFICATION/);
    expect(users).toMatch(/app\.post\("\/api\/user\/verify-govgr", requireAuth, requireGovgrEnabled,/);
    expect(users).toMatch(/app\.get\("\/api\/user\/verify-govgr\/challenge", requireAuth, requireGovgrEnabled,/);
  });

  it('still lets a member remove a verification', () => {
    expect(users).toMatch(/app\.delete\("\/api\/user\/verify-govgr", requireAuth, async/);
  });
});
