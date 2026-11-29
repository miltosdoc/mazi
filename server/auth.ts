/**
 * Sessions and sign-in.
 *
 * Sets up the session store and the two ways to prove who you are (a
 * password, Google), and exports the guards routes put in front of
 * themselves: requireAuth, requireAdmin, requireConsent.
 *
 * The routes that sit on top of this live in server/routers: registration,
 * account, password-reset and session. setupAuth registers them once the
 * session is in place.
 */
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import { Express } from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { pool } from "./db";
import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { communityRepo, userRepo } from "./storage";
import type { User as SelectUser, User, SafeUser } from "@shared/schema";
import { CURRENT_CONSENT_VERSION } from "../shared/consent";
import { registerRegistrationRoutes } from "./routers/registration";
import { registerAccountRoutes } from "./routers/account";
import { registerPasswordResetRoutes } from "./routers/password-reset";
import { registerSessionRoutes } from "./routers/session";

// Extend session interface to include returnTo property
declare module "express-session" {
  interface SessionData {
    returnTo?: string;
  }
}

// ─── Mobile OAuth handoff ────────────────────────────────────────────────────
// Google blocks OAuth inside webviews, so the Android app completes the flow
// in the system browser. The callback then redirects to mazi://auth?code=…
// which reopens the app; the app exchanges the one-time code for a session
// via POST /api/auth/mobile-exchange. Codes are single-use and short-lived.
const MOBILE_CODE_TTL_MS = 2 * 60 * 1000;
const mobileAuthCodes = new Map<string, { userId: number; returnTo: string; expires: number }>();

export function issueMobileAuthCode(userId: number, returnTo: string): string {
  // Opportunistic sweep so the map can't grow unbounded
  const now = Date.now();
  for (const [k, v] of mobileAuthCodes) {
    if (v.expires < now) mobileAuthCodes.delete(k);
  }
  const code = randomBytes(32).toString("hex");
  mobileAuthCodes.set(code, { userId, returnTo, expires: now + MOBILE_CODE_TTL_MS });
  return code;
}

export function consumeMobileAuthCode(code: string): { userId: number; returnTo: string } | null {
  const entry = mobileAuthCodes.get(code);
  if (!entry) return null;
  mobileAuthCodes.delete(code);
  if (entry.expires < Date.now()) return null;
  return { userId: entry.userId, returnTo: entry.returnTo };
}

declare global {
  namespace Express {
    interface User extends SelectUser { }
  }
}

const scryptAsync = promisify(scrypt);

export function sanitizeUser(user: User): SafeUser {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    profilePicture: user.profilePicture,
    isAdmin: user.isAdmin,
    accountStatus: user.accountStatus,
    requiresConsent: user.requiresConsent,
    locale: user.locale,
    theme: user.theme,
    usernameChangedAt: (user as any).usernameChangedAt ?? null,
    emailVerifiedAt: user.emailVerifiedAt,
  };
}


export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

export async function comparePasswords(supplied: string, stored: string) {
  const [hashed, salt] = stored.split(".");
  if (!hashed || !salt) {
    // Stored value isn't in the scrypt "<hex>.<salt>" format we produce.
    // This includes legacy/demo placeholder hashes (e.g. "$2b$10$demo").
    // Fail closed — never accept a password against a malformed hash, regardless of env.
    return false;
  }
  const hashedBuf = Buffer.from(hashed, "hex");
  const suppliedBuf = (await scryptAsync(supplied, salt, 64)) as Buffer;
  if (hashedBuf.length !== suppliedBuf.length) return false;
  return timingSafeEqual(hashedBuf, suppliedBuf);
}


/**
 * Require authentication middleware.
 * In demo mode, creates a fake user for testing.
 */
/**
 * Require admin authentication middleware.
 */
export const requireAdmin = (req: any, res: any, next: any) => {
  if (req.isAuthenticated() && req.user.isAdmin) {
    return next();
  }
  res.status(403).json({ message: 'Admin access required' });
};

/**
 * GDPR Art. 9 gate. Use AFTER requireAuth on any route that processes
 * special-category data (votes, proposal text, debate contributions).
 * Members who have not accepted the current canonical consent are blocked
 * with a 403 carrying the required version so the client can interstitial.
 *
 * Cleared by /api/user/consent/accept once the member accepts.
 */
export const requireConsent = (req: any, res: any, next: any) => {
  if (req.user?.requiresConsent === true) {
    return res.status(403).json({
      code: 'consent_required',
      currentVersion: CURRENT_CONSENT_VERSION,
      message: 'Explicit consent to the current privacy text is required before this action.',
    });
  }
  next();
};

export const requireAuth = (req: any, res: any, next: any) => {
  // Demo mode: bypass auth, use user 3 (maria) as demo user
  if (process.env.DEMO_MODE === 'true') {
    if (!req.user) {
      req.user = {
        id: 3,
        username: 'demo',
        email: 'demo@mazi.example',
        name: 'Demo User',
        profilePicture: null,
        isAdmin: true,
      };
    }
    return next();
  }

  if (req.isAuthenticated()) {
    return next();
  }

  res.status(401).json({ message: 'Authentication required' });
};


export function setupAuth(app: Express) {
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret) {
    throw new Error("SESSION_SECRET is required");
  }

  const isProduction = process.env.APP_ENV === "production";

  // Persist sessions in Postgres so restarts don't log everyone out and
  // multi-instance deployments share state. Table is auto-created on first
  // run; we use the same pool the rest of the app already opens.
  const PgStore = connectPgSimple(session);
  const sessionStore = new PgStore({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
  });

  const sessionSettings: session.SessionOptions = {
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    store: sessionStore,
    cookie: {
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
    },
  };

  app.set("trust proxy", 1);
  app.use(session(sessionSettings));
  app.use(passport.initialize());
  app.use(passport.session());

  passport.use(
    new LocalStrategy(async (identifier, password, done) => {
      try {
        // Username *or* email address.
        //
        // Self-service reset is keyed on the address — that is the only
        // thing a member who has forgotten their password reliably knows.
        // Sending them back to a login form that accepts only a username
        // hands them a new password and no way to use it: nothing in the
        // reset flow ever shows them the username, and for anyone who set
        // one up years ago, it is simply gone.
        //
        // Username first, so a username is never shadowed by someone
        // else's address, and the email lookup only runs for input that
        // could be an address at all.
        const user = await userRepo.getUserByUsername(identifier)
          ?? (identifier.includes('@') ? await userRepo.getUserByEmail(identifier) : undefined);
        if (!user) return done(null, false);

        // Demo mode: allow login by username alone for seeded demo accounts.
        // APP_ENV=production blocks DEMO_MODE in config.ts, so this branch is
        // unreachable in production by construction.
        if (process.env.DEMO_MODE === "true") {
          return done(null, user);
        }

        if (!user.password || !(await comparePasswords(password, user.password))) {
          return done(null, false);
        }
        return done(null, user);
      } catch (error) {
        return done(error);
      }
    }),
  );

  // Google OAuth Strategy — only register when credentials are configured
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    passport.use(
      new GoogleStrategy({
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: process.env.GOOGLE_CALLBACK_URL || "/auth/google/callback",
        scope: ["profile", "email"],
        proxy: true // This helps with proxied requests
      },
        async (accessToken, refreshToken, profile, done) => {
          try {
            // First check if user exists with this Google ID
            let user = await userRepo.getUserByProviderId(profile.id, 'google');

            if (user) {
              // User already exists, return it
              return done(null, user);
            }

            // Check if user exists with this email
            if (profile.emails && profile.emails.length > 0) {
              const email = profile.emails[0].value;
              const existingUser = await userRepo.getUserByEmail(email);

              if (existingUser) {
                // Update existing user with Google provider details
                // Signing in through Google proves the same mailbox our own
                // confirmation link would have proved, so an account that
                // arrives this way stops being "unverified" on the spot.
                const linkVerified = profile._json?.email_verified === true
                  || (profile.emails?.[0] as { verified?: boolean | string } | undefined)?.verified === true
                  || (profile.emails?.[0] as { verified?: boolean | string } | undefined)?.verified === 'true';

                const updatedUser = await userRepo.updateUser(existingUser.id, {
                  providerId: profile.id,
                  provider: 'google',
                  profilePicture: profile.photos?.[0]?.value || null,
                  ...(linkVerified && !existingUser.emailVerifiedAt
                    ? { emailVerifiedAt: new Date() }
                    : {}),
                });

                return done(null, updatedUser);
              }
            }

            // Create a new user with Google profile info.
            //
            // There is no separate "sign up with Google" — this callback is
            // the sign-up. Which is fine, and normal for OAuth, but it means
            // the address arriving here is the only one this account will
            // ever have.
            //
            // It used to fall back to the numeric Google profile id at
            // gmail.com when Google returned no address: a fabricated mailbox
            // belonging to nobody, or to a stranger. That was survivable only
            // while Mazi sent no mail at all. It now sends password-reset
            // links, so an invented address is a reset link posted to someone
            // else. Refuse instead.
            const name = profile.displayName || 'User';
            const email = profile.emails?.[0]?.value;
            if (!email) {
              return done(null, false, {
                message: 'Η Google δεν επέστρεψε διεύθυνση email. '
                  + 'Επιτρέψτε την πρόσβαση στο email σας ή εγγραφείτε με email και κωδικό.',
              });
            }

            // Generate a unique username
            const baseUsername = (profile.displayName || 'user').toLowerCase().replace(/\s+/g, '');
            let username = baseUsername;
            let attempt = 1;

            // Find a unique username
            while (true) {
              const existingUser = await userRepo.getUserByUsername(username);
              if (!existingUser) break;
              username = `${baseUsername}${attempt}`;
              attempt++;
            }

            // Create the new user
            // Google states whether it has verified the address. When it
            // has, asking the member to prove the same mailbox to us again
            // is ceremony: Google's check is the stronger of the two, and a
            // confirmation email nobody needed is still a confirmation email
            // in their inbox.
            const googleVerified = profile._json?.email_verified === true
              || (profile.emails?.[0] as { verified?: boolean | string } | undefined)?.verified === true
              || (profile.emails?.[0] as { verified?: boolean | string } | undefined)?.verified === 'true';

            const newUser = await userRepo.createUser({
              username,
              name,
              email,
              provider: 'google',
              providerId: profile.id,
              profilePicture: profile.photos?.[0]?.value || null,
              emailVerifiedAt: googleVerified ? new Date() : null,
            } as any);

            // Auto-enrol in the General community, same as local
            // registration. Best-effort: never block a Google signup.
            try {
              const general = await communityRepo.getGeneralCommunity();
              if (general) {
                await communityRepo.ensureMember(general.id, newUser.id);
              } else {
                console.warn(`[enrol] no General community exists — user ${newUser.id} signed up with no community`);
              }
            } catch (enrolErr: any) {
              // Swallowed on purpose, but never silently: a user outside the
              // General community sees an empty platform, and the only clue
              // this happened is the log line.
              console.error(`[enrol] General-community enrolment failed for Google user ${newUser.id}: ${enrolErr?.message}`);
            }

            return done(null, newUser);
          } catch (error) {
            return done(error);
          }
        })
    );
  } else {
  }

  passport.serializeUser((user, done) => done(null, user.id));
  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await userRepo.getUser(id);
      done(null, user);
    } catch (error) {
      done(error);
    }
  });

  // The routes that use the session set up above. They are registered here,
  // in this order, because sign-in must exist before anything that needs it.
  registerRegistrationRoutes(app);
  registerAccountRoutes(app);
  registerPasswordResetRoutes(app);
  registerSessionRoutes(app);
}
