-- 0067_consent_general_communities
--
-- Το Mazi απευθύνεται σε κάθε είδους κοινότητα, όχι μόνο σε πολιτικές. Το
-- κείμενο συναίνεσης δεν μιλά πια για «πολιτικές απόψεις» γενικά: εξηγεί ότι
-- όσα γράφει και ψηφίζει ένα μέλος μπορεί, ανάλογα με την κοινότητα, να
-- αποκαλύπτουν δεδομένα ειδικής κατηγορίας. Η ταυτοποίηση μέσω Gov.gr
-- αφαιρέθηκε από το κείμενο, γιατί δεν προσφέρεται (shared/consent.ts,
-- CURRENT_CONSENT_VERSION = 2026-11-29.1).
--
-- Όπως στο 0057: ξαναγίνεται true το requires_consent για όποιον δεν έχει
-- αποδεχτεί ακόμη τη νέα έκδοση. Τρέχει με ασφάλεια και δεύτερη φορά.

UPDATE "users" SET "requires_consent" = true
WHERE "requires_consent" = false
  AND NOT EXISTS (
    SELECT 1 FROM "user_consents" c
    WHERE c."user_id" = "users"."id"
      AND c."consent_version" = '2026-11-29.1'
      AND c."withdrawn_at" IS NULL
  );
