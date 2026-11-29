/**
 * Account Router
 *
 * A member's own account: who they are signed in as, the language, theme,
 * name and handle they chose, and deleting the account.
 */
import type { Express } from "express";
import { userRepo } from "../storage";
import { isAccentTheme } from "@shared/theme";
import { USERNAME_CHANGE_COOLDOWN_DAYS, normalizeUsername, usernameChangeAvailableAt, validateUsername } from "@shared/user-identity";
import { User } from "@shared/schema";
import { isUniqueViolation } from "../utils/db-errors";
import { reportRouteError } from "../utils/route-error";
import { sanitizeUser, requireAuth } from "../auth";

export function registerAccountRoutes(app: Express): void {
  app.get("/api/user", (req, res) => {
    if (!req.isAuthenticated()) return res.sendStatus(401);
    res.json(sanitizeUser(req.user as User));
  });


  /**
   * The language the member reads Mazi in, and therefore the language
   * every email to them is written in. Set by the language switcher, so
   * choosing a language once covers both without a second setting to find.
   */
  app.put("/api/user/locale", requireAuth, async (req: any, res) => {
    const locale = req.body?.locale;
    if (locale !== 'el' && locale !== 'en') {
      return res.status(400).json({ message: "Μη υποστηριζόμενη γλώσσα" });
    }
    try {
      await userRepo.updateUser(req.user.id, { locale });
      res.json({ ok: true, locale });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Η γλώσσα δεν αποθηκεύτηκε" });
    }
  });

  /**
   * The member's colour theme. Set from the header picker; the interface has
   * already switched by the time this lands, so this only makes the choice
   * follow them to the next device.
   */
  app.put("/api/user/theme", requireAuth, async (req: any, res) => {
    const theme = req.body?.theme;
    if (!isAccentTheme(theme)) {
      return res.status(400).json({ message: "Μη υποστηριζόμενο θέμα" });
    }
    try {
      await userRepo.updateUser(req.user.id, { theme });
      res.json({ ok: true, theme });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Το θέμα δεν αποθηκεύτηκε" });
    }
  });

  /**
   * The member's display name.
   *
   * Account data, not a public label: it addresses their email and appears in
   * their own account view, and nothing renders it to anyone else. So it is
   * freely editable — no uniqueness to protect, nobody citing it.
   */
  app.put("/api/user/name", requireAuth, async (req: any, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (name.length < 2 || name.length > 80) {
      return res.status(400).json({ message: "Το όνομα πρέπει να έχει 2–80 χαρακτήρες" });
    }
    try {
      await userRepo.updateUser(req.user.id, { name });
      res.json({ ok: true, name });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Το όνομα δεν αποθηκεύτηκε" });
    }
  });

  /**
   * The member's public handle.
   *
   * This is the label shown wherever they appear, so it carries every
   * constraint the display name does not: a charset that cannot be used to
   * impersonate, a reserved list, uniqueness, and a wait between changes
   * because other members cite it.
   *
   * Editable at all because of Google sign-ups: those handles were generated
   * from a Google display name and appended with a digit on collision, so
   * those members are carrying a name they were never asked about.
   */
  app.put("/api/user/username", requireAuth, async (req: any, res) => {
    const checked = validateUsername(req.body?.username);
    if (!checked.ok) {
      const message = {
        too_short: "Το όνομα χρήστη είναι πολύ σύντομο",
        too_long: "Το όνομα χρήστη είναι πολύ μεγάλο",
        charset: "Χρησιμοποιήστε λατινικά πεζά, αριθμούς και . _ -",
        reserved: "Αυτό το όνομα χρήστη δεν είναι διαθέσιμο",
        taken: "Αυτό το όνομα χρήστη χρησιμοποιείται ήδη",
      }[checked.reason];
      return res.status(400).json({ message, reason: checked.reason });
    }
    const username = checked.username;

    try {
      const me = await userRepo.getUser(req.user.id);
      if (!me) return res.status(404).json({ message: "Ο λογαριασμός δεν βρέθηκε" });

      // Re-picking the same handle is not a change and must not start a new
      // wait — otherwise saving the form twice costs a month.
      if (normalizeUsername(me.username) === username) {
        return res.json({ ok: true, username: me.username, unchanged: true });
      }

      const availableAt = usernameChangeAvailableAt((me as any).usernameChangedAt);
      if (availableAt) {
        return res.status(429).json({
          message: `Μπορείτε να αλλάξετε ξανά όνομα χρήστη μετά τις ${availableAt.toLocaleDateString('el-GR')}`,
          availableAt: availableAt.toISOString(),
          cooldownDays: USERNAME_CHANGE_COOLDOWN_DAYS,
        });
      }

      // Case-insensitive, matching how invitations resolve a handle: taking
      // "Nikos" while "nikos" exists would produce two members nobody can
      // tell apart in a member list.
      const taken = () => res.status(409).json({ message: "Αυτό το όνομα χρήστη χρησιμοποιείται ήδη", reason: 'taken' });
      const clash = await userRepo.getUserByUsername(username);
      if (clash && clash.id !== req.user.id) return taken();

      // The check above is a courtesy; the unique index on the lower-cased
      // handle is the rule. Two members asking for the same free handle at
      // the same moment both pass the check, and one of them lands here.
      try {
        await userRepo.updateUser(req.user.id, { username, usernameChangedAt: new Date() });
      } catch (error) {
        if (isUniqueViolation(error)) return taken();
        throw error;
      }
      res.json({ ok: true, username });
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({ message: "Το όνομα χρήστη δεν αποθηκεύτηκε" });
    }
  });


  // Delete user account endpoint
  app.delete("/api/user", async (req, res) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Πρέπει να είστε συνδεδεμένοι για να διαγράψετε τον λογαριασμό σας" });
    }

    try {
      const userId = req.user.id;
      const success = await userRepo.deleteUser(userId);

      if (success) {
        // Log the user out after successful deletion
        req.logout((err) => {
          if (err) {
            // Still return success even if logout fails
          }

          res.json({
            success: true,
            message: "Ο λογαριασμός σας έχει διαγραφεί επιτυχώς.",
          });
        });
      } else {
        res.status(500).json({
          success: false,
          message: "Υπήρξε πρόβλημα κατά τη διαγραφή του λογαριασμού σας"
        });
      }
    } catch (error) {
      reportRouteError(req, error);
      res.status(500).json({
        success: false,
        message: "Σφάλμα κατά τη διαγραφή του λογαριασμού"
      });
    }
  });
}
