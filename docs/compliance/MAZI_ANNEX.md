# Mazi — what the inherited compliance file does and does not cover

**Status: not signed off. Mazi must not take real members until the items under "Before launch" are closed by the controller.**

Every other document in this folder was written for AgoraX: a closed direct-democracy instance of at most 1,000 Gov.gr-verified members, processing political opinions, on the lawful bases Art. 9(2)(d) (not-for-profit body with a political aim) and Art. 9(2)(a) (explicit consent). They were renamed to Mazi with the rest of the repository. Their analysis was not redone. Where they and this annex disagree, this annex describes Mazi.

## What is different in Mazi

| Topic | AgoraX file says | Mazi |
|---|---|---|
| Who uses it | Members of a political or civic community | Any community: associations, buildings, clubs, cooperatives, unions, parishes, patient groups |
| Special-category data | Political opinions, always | Depends on the community. May be political opinions, religious or philosophical beliefs, trade-union membership or health data, or none. Treated as special-category throughout |
| Lawful basis, Art. 9 | 9(2)(d) primary, 9(2)(a) backstop | **9(2)(a) only.** Explicit consent is asked of every member at registration (`shared/consent.ts`, version 2026-11-29.1). 9(2)(d) is dropped from the privacy notice: the operator of a general platform is not itself a body with a political, philosophical, religious or trade-union aim |
| Identity verification | Gov.gr Solemn Declaration; salted AFM hash; named demographics | **Removed** (code, service and stored data; migration `0069`). One account per email address; the community's own admission control decides who is a member |
| One person, one vote | AFM hash guarantees one account per real person | Not guaranteed by the platform. Rests on each community's join policy (open, approval, invite-only). Email addresses are not required to be verified before voting |
| First-generation polls (`votes` table: member id beside the chosen option; finding G4 / path C in `AUDIT_IDENTITY_VOTE_ANONYMITY.md`, also in `DEPLOYMENT_HARDENING.md`) | Open finding: deprecate, or apply blind signatures | **Removed.** No route reached them; the eight tables are dropped by migration `0072` and the code is deleted. The finding no longer applies. On an installation that held such rows, export them before migrating |
| Blind-signature verification (`shared/blind-sig.ts`), described as sound in `CRYPTO_AUDIT.md` and `AUDIT_IDENTITY_VOTE_ANONYMITY.md` | The check verified the signature on the prepared message and ignored the token presented beside it. One member's single signature was accepted with any number of fresh tokens, each counted as a ballot (and each registered as a panelist), and the earliest-cast time in the token could be rewritten | **Fixed 29 Nov 2026.** The prepared message must end with the presented token. Reproduced before the fix (a third ballot from two voters) and covered by `blind-sig.test.ts` and the live HTTP check. The inherited audits did not find it; treat their conclusion on one-member-one-ballot as wrong for any deployment without this fix |
| SQL injection in `PATCH /api/notification-preferences` (not in any inherited audit) | The handler passed the request body to a function that pasted its values into the text of an `UPDATE`. Any signed-in member could run arbitrary SQL: reproduced by an ordinary member making themselves platform administrator with one request | **Fixed 29 Nov 2026.** The body is validated (booleans, 1–168 hours, no other key) and written through typed, bound parameters. A test fails if raw SQL text is used anywhere but one file whose identifiers are fixed constants |
| Polling panel | Certified polls weighted to Greek population margins; separate consent (`shared/polling.ts`, `DPIA_POLLING.md`) | Kept, by decision (29 Nov 2026), unchanged. It asks for Greek region and past vote because certified polls are weighted to the Greek population; its own consent and `DPIA_POLLING.md` still apply as written |

## What carries over unchanged

The vote-linkage audit, the anonymous-voting design, the crypto audit, the service-separation decision, deployment hardening, the erasure-versus-hash-chain policy, and the content-notice procedure describe the engine, which Mazi has not changed.

## Before launch

1. **Controller sign-off** on the lawful basis above, in particular dropping Art. 9(2)(d). This is a legal judgment and has not been reviewed by a lawyer or DPO.
2. **DPIA** (`DPIA.md`): redo the necessity and risk sections for general communities. New risks to assess: members of a small community being identifiable from their posts; communities whose very membership is special-category data (a patients' association, a union branch); weaker one-person-one-vote.
3. **ROPA** (`ROPA.md`): remove the Gov.gr processing activity (the processing itself no longer exists), restate purposes and categories of data subjects.
4. **Privacy notice** (`PRIVACY_NOTICE.md`): this file is the AgoraX text. The notice members actually see is `client/src/pages/privacy.tsx`, which has been adapted; bring this file in line with it or delete it.
5. **Roles**: for a closed community run by an association, decide whether the operator is sole controller, joint controller with the association, or its processor. AgoraX never had to answer this; Mazi does, and it changes the notice and the contracts.
6. **Terms, section 7** still says votes are consultative. Decide whether that is the position for an association that adopts its statute by a Mazi vote.
7. **Real domain and sender** in place of `mazi.example`, and the controller's contact details in the notice.
