# Generalization plan: AgoraX for non-political communities

Audit of `miltosdoc/agorax-platform` at commit `da47c9a` (14 Nov 2026). Read-only: no code was changed, and the test suite and typecheck were not run.

## Status in the Mazi repository (29 Nov 2026)

The plan below was written before the decision to build Mazi as its own repository. There is therefore no `civic`/`general` profile switch: Mazi is the general edition, and AgoraX stays as it is.

| Phase | State |
|---|---|
| Name, logo, identifiers, domains | Done. Domains are the placeholder `mazi.example` until a real one exists |
| 2. Consent and legal text | Done in code; legal sign-off open (`docs/compliance/MAZI_ANNEX.md`) |
| 3. AI prompts | Done; not yet run against a live model |
| 4. Copy and vocabulary | Done for the interface. Proposal categories unchanged |
| 5. Switch off what does not apply | Gov.gr verification is removed entirely (code, Python service, stored columns). The polling panel stays, by decision (29 Nov): it is a population-polling tool and keeps its Greek profile questions and weighting. Municipality seeding has no caller; nothing to switch off |
| 6. Community templates | Not started |
| 7. Identity providers | Not started; there is no identity check beyond the email address |
| i18n track | Not started |

## Bottom line

The engine is already domain-neutral. What is political is the wrapper: brand, landing and help copy, the consent text, the LLM prompts, the polling panel, and the points vocabulary. This is a configuration and copy job, not a rewrite, and a fork is not justified.

Recommendation: **one codebase, one new instance-level setting (`INSTANCE_PROFILE = civic | general`), deployed as a separate instance under its own name and domain.** The couplings found are almost all instance-wide (brand, consent, prompts, panel), so a per-community "type" would not remove them.

## 1. What is already neutral (leave alone)

| Area | Where | Note |
|---|---|---|
| Vote kinds | `shared/proposal-kinds.ts` | `decision`, `statute`, `election`, `poll`, with per-community majority, quorum and duration rules. The comments already cite an association's statute as the sizing case. |
| Lifecycle | `shared/proposal-lifecycle.ts` | No political assumption. |
| Community governance | `shared/community-settings.ts`, `shared/governable-settings.ts` | Managed vs autonomous, join policy (open / approval / invite-only), proposal policy, visibility. |
| Statutes and constitution | `shared/statute-*.ts`, `shared/article-ballot.ts`, `server/utils/constitution.ts` | Article-level ballots, assembled constitution with fingerprint. |
| Voting core | `server/voting/`, `shared/blind-sig.ts`, `server/voting/vote-chain.ts`, `chain-anchor.ts`, `packages/voting-sdk/` | **Out of scope. Not to be touched in any phase.** |
| Amendments, sortition, forum, library, conferences, notifications, feed | respective routers and storage modules | Neutral in logic; only labels and prompts carry framing. |

One correction to an assumption in the original brief: **gov.gr verification does not gate voting.** Casting a vote requires login, consent and community membership (`server/routers/proposals.ts:814`, `:901`). `requireGovgrVerification` is explicitly retired because nothing reads it (`shared/governable-settings.ts:147`). The only live consumer of `govgrVerified` is Democracy Points redemption (`server/economy/redemption.ts:37`). So "make identity pluggable" is not a blocker; it moves to the last phase.

What actually stands between one person and several votes today (handlers read in full, second pass):

- **One ballot per account per proposal.** Enforced: unique blind-signature issuance per (proposal, user) in anonymous mode, and the voting backend in pseudonymous mode.
- **Community membership.** Enforced at vote and blind-sign (`isCommunityMember`). In an open community, joining is one unauthenticated-by-anyone POST (`server/routers/communities.ts:437`).
- **Email verification gates nothing.** `emailVerifiedAt` is set and displayed, but no route checks it: an account with an unverified, made-up address can log in, join an open community and vote.
- **Device cap at registration is advisory.** Three accounts per device fingerprint + IP, checked only when the client sends a fingerprint (`server/auth.ts:502`); a direct POST skips it.
- **No voter-roll freeze.** Sortition requires 7 days of membership (`server/utils/sortition.ts:61`); voting has no such rule. An account that joins an open community during the voting window can vote immediately.

So for invite-only and approval communities the guarantee is the admission list, the same as a paper membership register. For open communities, one person can cast several binding votes with throwaway addresses. Decision (29 Nov): keep this as it is in the general edition. Two fixes that do not touch the voting core, if wanted later: require a verified email to vote, and freeze the roll when voting opens.

## 2. Where political or Greek-state assumptions are hard-coded

| # | Coupling | Where | Size |
|---|---|---|---|
| A | Consent text asserts processing of "political opinions" (GDPR Art. 9) and gov.gr identification, shown to every user; hash of exact text is stored | `shared/consent.ts`, gate `requireConsent` in `server/auth.ts:172`, migration `0057` | 1 file + version bump + migration |
| B | LLM prompts frame the product as a direct-democracy platform and the text as political | `server/utils/llm-validation.ts` (moderation prompt, `civic` score), `ai-merger.ts` (3 prompts, "πολιτικών κειμένων"), `proposal-compiler.ts:57`, `media-scripts.ts:182`, `poll-compiler.ts` | 5 files |
| C | Landing tour, FAQ, guide, how-it-works | `client/src/components/landing/copy.ts` (656 lines), `faq/faq-content.ts` (743), `guide/guide-copy.ts` (401), `pages/how-it-works.tsx` (465) | largest single item |
| D | Privacy notice and terms written for political data | `client/src/pages/privacy.tsx` (565), `terms.tsx` (504) | legal text |
| E | Brand: "Agora"/"Αγορά"/"AgoraX" as literals | ~30 files each. `platform_name` exists as a setting but only the settings page reads it (`client/src/pages/platform-settings.tsx:38`) | mechanical |
| F | Democracy Points and Democracy Score vocabulary | `server/economy/`, `server/utils/democracy-score.ts`, `pages/democracy-points.tsx`, community dashboard and rails; "democra*" appears in 56 files | naming + feature flag |
| G | Polling panel tied to Greek population statistics: NUTS-2 regions, 2023 vote, ELSTAT margins | `shared/polling.ts`, `shared/polling-schema.ts`, `server/stats/population-margins.ts`, `stats-sidecar/` | feature flag, not a rewrite |
| H | Proposal categories lead with Politics, Local Government, Legislation, Elections, EU | `client/src/components/ui/category-icon.tsx` (Greek literals as keys) | 1 file + data |
| I | Greek municipality seeding | `server/utils/osm-seed.ts` | removed (nothing called it) |
| J | Gov.gr identity: columns, routes, Python service | `shared/schema.ts:28-37`, `server/routers/users.ts:195-340`, `server/routers/ballot.ts`, `ballot_service/`; 22 files, 105 references | isolate, do not delete |
| K | General community auto-enrolment at sign-up | `server/auth.ts:445`, `:595` | product decision |
| L | Greek text outside the locale files | 121 files in `client/src`, `server`, `shared` (emails, notifications, API messages, `refusalOptionLabel`, verify-ballot page) | not needed for a Greek launch; blocks any non-Greek community |

## 3. Phased change list

Each phase ships on its own branch, keeps existing tests green, and leaves the `civic` profile byte-for-byte unchanged in behaviour.

**Phase 1: instance profile and brand. Low risk.**
New `shared/instance-profile.ts` exporting the profile and a feature map (`surveysPanel`, `points`, `govgrVerification`, `osmSeed`, `generalCommunity`). Read from env, exposed to the client through an existing public config route. Make `platform_name` actually drive the header, emails, page titles and share cards. Touches `server/config.ts`, `client/src/lib/`, shell and layout components, `server/utils/email-templates.ts`, `mailer.ts`.

**Phase 2: consent and legal text. Low code risk, legal sign-off required.**
Profile-keyed consent text in `shared/consent.ts` with its own version string; migration re-prompting only where the text changed. Profile-keyed privacy and terms pages. Touches `shared/consent.ts`, one migration, `privacy.tsx`, `terms.tsx`, `docs/compliance/` (DPIA, ROPA need a general-edition annex).

**Phase 3: LLM prompts. Medium risk (behaviour regressions).**
Move the five prompt sets behind a profile lookup. General wording: "community decision platform", "texts a group decides on". Keep the JSON key `civic` for compatibility and change only its description to "concerns a real matter of this community". Keep the "never block harsh criticism of institutions" rule in both profiles. Add prompt snapshot tests and re-run `tests/unit/amendment-merger.test.ts`.

**Phase 4: copy and vocabulary. Medium effort, low risk.**
A profile override layer on top of `el.ts`/`en.ts` for keys that say citizen, democracy, civic. A second landing `copy.ts`, FAQ and guide for the general profile, written fresh, not search-and-replaced. Neutral category set per profile (H). Points and score renamed or hidden by the Phase 1 flags (F). `npm run check:i18n` must cover both profiles.

**Phase 5: switch off what does not apply. Low risk.**
Under `general`: hide the certified polling panel and its onboarding (G), skip OSM seeding (I), hide gov.gr verification UI and routes (J), decide General community behaviour (K). Code stays; nothing is deleted.

**Phase 6 (optional): community templates.**
A preset picker at community creation (association, building or housing co-op, club, cooperative, parents' association, professional body) that fills vote-rule defaults and offers a statute skeleton. New feature; `client/src/components/community/community-form.tsx`, `shared/community-settings.ts`, one nullable column.

**Phase 7 (optional): identity providers.**
Rename the gov.gr-specific columns behind a `VerificationProvider` interface so a general instance can add another proof (organisational email domain, member list import, eID of another country). Only worth doing when a customer needs stronger than email plus admission.

**Separate track: finish i18n (L).**
121 files with Greek literals. Required before any non-Greek community can use either edition. Independent of the profile work.

## 4. Open questions for Miltos

Answered 29 Nov: (1) same licence, possibly a new repo; (3) explicit consent for everyone; (6) open communities behave as they do now. Still open: 2, 4, 5, 7, 8.

1. **Licence.** The repo is CC BY-NC 4.0, copyright Meditalks eHealth AB. If the general edition will ever be sold or hosted for a fee, the licence and any outside contributions need sorting before launch. Is the general edition commercial?
2. **Same instance or separate?** Plan assumes a separate deployment with its own name and domain, so the civic brand stays political and the new one does not inherit it. Confirm.
3. **Consent basis.** Votes in a chess club are not Art. 9 data; votes in a union branch or a parish council are. Does the general edition keep explicit Art. 9 consent for everyone (safe, heavier onboarding) or make it a per-community flag?
4. **Points.** Off in the general edition, or kept under a neutral name?
5. **General community.** Does a general-edition user land in a platform-wide public community at sign-up, or only in the communities they join?
6. **Open communities.** With email-only accounts, should the general edition allow open join policy for binding votes (statute, election), or restrict those to approval and invite-only communities?
7. **Language.** Greek-only at launch, or is the i18n track a prerequisite?
8. **Name.** Needed before Phase 1 and Phase 4 copy.
