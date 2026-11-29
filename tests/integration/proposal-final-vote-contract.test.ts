import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('Proposal Final Vote Contract', () => {
  // The proposal routes live in four files; the contract is about all of them.
  const proposalsRouter = ['proposals', 'proposal-lifecycle', 'proposal-voting', 'proposal-sortition']
    .map((name) => readFileSync(join(__dirname, `../../server/routers/${name}.ts`), 'utf8'))
    .join('\n');

  const proposalStorage = readFileSync(
    join(__dirname, '../../server/storage/proposals.ts'),
    'utf8'
  );

  describe('Storage Contract', () => {
    it('casts every ballot through the hash chain', () => {
      expect(proposalStorage).toMatch(/castProposalVoteWithChain\(/);
      expect(proposalStorage).toMatch(/castAnonymousVoteWithChain\(/);
    });

    it('casts an anonymous ballot on the vote connection, which cannot read identity tables', () => {
      expect(proposalStorage).toMatch(/castAnonymousVoteWithChain\(\{[^}]*database: voteDb/);
    });

    it('looks a receipt up without ever returning the choice', () => {
      const lookups = proposalStorage.slice(proposalStorage.indexOf('async findBallotByRowHash('));
      expect(lookups).toMatch(/async findBallotByToken\(/);
      expect(lookups.slice(0, lookups.indexOf('async engagement('))).not.toMatch(/proposalVotes\.choice|select\(\)/);
    });
  });

  describe('Route Contract', () => {
    it('exposes POST /api/proposals/:id/vote, GET /api/proposals/:id/vote-results', () => {
      expect(proposalsRouter).toMatch(/\/api\/proposals\/:id\/vote/);
      expect(proposalsRouter).toMatch(/\/api\/proposals\/:id\/vote-results/);
    });

    it('refuses votes outside voting lifecycle phase', () => {
      expect(proposalsRouter).toMatch(/status.*!==.*voting|voting.*!==.*status/);
    });

    it('refuses votes from non-members', () => {
      expect(proposalsRouter).toMatch(/community member|Only community members/);
    });

    it('finalize transitions to decided on quorum, archived otherwise', () => {
      expect(proposalsRouter).toMatch(/decided.*archived|meetsQuorum/);
    });
  });
});
