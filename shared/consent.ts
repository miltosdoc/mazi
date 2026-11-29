/**
 * Consent text and version — single source of truth for client + server.
 *
 * GDPR Art. 7 requires that consent be specific, informed, and revocable;
 * Art. 9(2)(a) requires that explicit consent be obtained for processing
 * special-category data. Mazi serves any kind of community, so whether what
 * a member writes or votes reveals such data depends on the community (a
 * union branch, a parish council, a patients' association); explicit consent
 * is therefore asked of everyone, whatever they join. The `consent_text_hash`
 * stored in `user_consents` is sha256 of CONSENT_TEXT[locale] for the
 * current version — so we can prove later *what exact text* a member saw.
 *
 * When updating the consent text:
 *   1. Bump CURRENT_CONSENT_VERSION (date-based, ISO YYYY-MM-DD).
 *   2. Update both `el` and `en` text.
 *   3. Add a migration that sets users.requires_consent back to true for
 *      everyone without an acceptance of the new version: nothing else
 *      re-prompts them (see migrations/0067_consent_general_communities.sql).
 */

export const CURRENT_CONSENT_VERSION = '2026-11-29.1';

export type ConsentLocale = 'el' | 'en';

/**
 * Canonical consent text. The exact bytes shown to the member determine
 * `consent_text_hash`. Do not edit casually — bump CURRENT_CONSENT_VERSION
 * if you change a character.
 */
export const CONSENT_TEXT: Record<ConsentLocale, string> = {
  el: `Συγκατάθεση για επεξεργασία δεδομένων ειδικής κατηγορίας — έκδοση ${CURRENT_CONSENT_VERSION}

Με την εγγραφή μου στο Mazi συναινώ ρητά:

1. Στην επεξεργασία όσων γράφω και του τρόπου που ψηφίζω στις κοινότητές μου (προτάσεις, σχόλια, τροπολογίες, ψήφοι). Ανάλογα με την κοινότητα — για παράδειγμα ένα σωματείο εργαζομένων, έναν πολιτικό ή θρησκευτικό σύλλογο, έναν σύλλογο ασθενών — αυτά μπορεί να αποκαλύπτουν δεδομένα ειδικής κατηγορίας κατά το Άρθρο 9 του ΓΚΠΔ, όπως πολιτικά φρονήματα, θρησκευτικές ή φιλοσοφικές πεποιθήσεις, συμμετοχή σε συνδικαλιστική οργάνωση ή δεδομένα υγείας.
2. Στην καταγραφή της δραστηριότητάς μου για λόγους πρόληψης κατάχρησης (διεύθυνση IP, αναγνωριστικό συσκευής).

Η ψήφος μου στις ψηφοφορίες των προτάσεων καταγράφεται ανώνυμα: δεν συνδέεται με την ταυτότητά μου και ούτε οι διαχειριστές της βάσης δεδομένων μπορούν να ανακτήσουν την επιλογή μου· καταγράφεται μόνο ότι συμμετείχα. Τα σχόλια, οι προτάσεις, οι τροπολογίες, η υποστήριξη προτάσεων, οι ψήφοι σε συζητήσεις και σε τροπολογίες, καθώς και οι ψήφοι για τις ρυθμίσεις της κοινότητας συνδέονται με τον λογαριασμό μου. Δείτε την Ενημέρωση για την Επεξεργασία Δεδομένων για όλες τις λεπτομέρειες.

Έχω το δικαίωμα να αποσύρω τη συγκατάθεσή μου ανά πάσα στιγμή (Άρθρο 7(3) ΓΚΠΔ), να ζητήσω πρόσβαση/διαγραφή των δεδομένων μου (Άρθρα 15–17), και να υποβάλω καταγγελία στη Σουηδική Αρχή Προστασίας Δεδομένων (IMY).`,

  en: `Consent to processing of special-category data — version ${CURRENT_CONSENT_VERSION}

By registering on Mazi I explicitly consent to:

1. Processing of what I write and how I vote in my communities (proposals, comments, amendments, votes). Depending on the community — for example a trade union, a political or religious association, a patients' association — this may reveal special-category data about me under GDPR Article 9, such as political opinions, religious or philosophical beliefs, trade-union membership or health data.
2. Activity logging for abuse prevention (IP address, device fingerprint).

My vote in proposal ballots is recorded anonymously: it is not linked to my identity and not even database administrators can recover my choice; only the fact that I took part is recorded. My comments, proposals, amendments, proposal support, votes in discussions and on amendments, and votes on community settings are linked to my account. See the Privacy Notice for full details.

I have the right to withdraw consent at any time (Art. 7(3) GDPR), to request access to or erasure of my data (Art. 15–17), and to lodge a complaint with the Swedish Authority for Privacy Protection (IMY).`,
};

/** What a client sends back to acknowledge consent. */
export interface ConsentAcceptance {
  version: string;
  locale: ConsentLocale;
}

/** Validate a client-supplied consent block against the current canonical text. */
export function validateConsent(input: unknown): ConsentAcceptance | null {
  if (typeof input !== 'object' || input === null) return null;
  const obj = input as Record<string, unknown>;
  if (obj.version !== CURRENT_CONSENT_VERSION) return null;
  if (obj.locale !== 'el' && obj.locale !== 'en') return null;
  return { version: CURRENT_CONSENT_VERSION, locale: obj.locale };
}
