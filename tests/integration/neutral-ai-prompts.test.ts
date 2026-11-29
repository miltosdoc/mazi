/**
 * The prompts that check, draft, merge and narrate proposals must describe
 * Mazi as a platform for any community, and must keep the one rule that
 * matters most: criticism of people in a role is never blocked.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../../server/utils/${p}`, import.meta.url), 'utf8');
const PROMPT_FILES = ['llm-validation.ts', 'ai-merger.ts', 'proposal-compiler.ts', 'media-scripts.ts', 'media-script-templates.ts'];

describe('AI prompts for general communities', () => {
  it('no longer frame the product as a political or democracy platform', () => {
    for (const file of PROMPT_FILES) {
      const src = read(file);
      expect(src, file).not.toMatch(/πολιτικών κειμένων|άμεσης δημοκρατίας|δημοκρατικής πλατφόρμας|συμμετοχικής δημοκρατίας|digital democracy/);
    }
  });

  it('keep the abuse check from blocking criticism of those who run things', () => {
    const src = read('llm-validation.ts');
    expect(src).toMatch(/μην τα μπλοκάρεις ΠΟΤΕ/);
    expect(src).toMatch(/κριτική στη διοίκηση της κοινότητας/);
    expect(src).toMatch(/πολιτικούς ή οποιονδήποτε\s+θεσμό/);
    expect(src).toMatch(/Αμφιλεγόμενες, ριζοσπαστικές ή μειοψηφικές θέσεις/);
  });

  it('keep the response shape the server parses', () => {
    const src = read('llm-validation.ts');
    for (const key of ['"abuse"', '"clarity"', '"structure"', '"civic"', '"feedback"']) expect(src).toContain(key);
  });

  it('tell the drafting assistant to accept any community topic and stay faithful', () => {
    const src = read('proposal-compiler.ts');
    expect(src).toMatch(/communities of any kind/);
    expect(src).toMatch(/Accept every legitimate community topic/);
    expect(src).toMatch(/Stay strictly faithful to the user's intent/);
  });
});
