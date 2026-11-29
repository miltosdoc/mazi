# API reference

Generated from the routers by `node scripts/list-routes.mjs`. Do not edit by hand; a test fails when this file is out of date.

255 endpoints. "Who may call" is read from the middleware on the route line: **anyone**, a signed-in **member**, a member who has **given consent** to the current privacy text, or a **platform admin**. It is the first gate only: most routes then check community membership or role inside the handler, and some "anyone" routes still answer 401 or 403 from inside. Every state-changing request also needs the CSRF token from `GET /api/csrf`.

Errors are JSON: `{ "message": "…" }` with a 4xx or 5xx status. An unknown `/api` path is a 404 in the same form.

## account

`server/routers/account.ts` — 6 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/user` | anyone |
| `PUT` | `/api/user/locale` | member |
| `PUT` | `/api/user/theme` | member |
| `PUT` | `/api/user/name` | member |
| `PUT` | `/api/user/username` | member |
| `DELETE` | `/api/user` | anyone |

## admin

`server/routers/admin.ts` — 4 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/admin/accounts` | platform admin |
| `GET` | `/api/admin/accounts/:userId/activity` | platform admin |
| `POST` | `/api/admin/accounts/:userId/ban` | platform admin |
| `POST` | `/api/admin/accounts/:userId/approve` | platform admin |

## amendments

`server/routers/amendments.ts` — 13 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals/:id/amendments` | anyone |
| `POST` | `/api/proposals/:id/amendments` | member, consent given |
| `POST` | `/api/amendments/:id/review` | member |
| `POST` | `/api/amendments/:id/vote` | member, consent given |
| `POST` | `/api/amendments/:id/rejection-vote` | member, consent given |
| `GET` | `/api/proposals/:id/amendment-comments` | anyone |
| `POST` | `/api/amendments/:id/comments` | member, consent given |
| `GET` | `/api/proposals/:id/amendments/duplicates` | anyone |
| `GET` | `/api/proposals/:id/amendments/signals` | anyone |
| `GET` | `/api/proposals/:id/sortition-input` | member |
| `POST` | `/api/proposals/:id/sortition-amendments` | member |
| `GET` | `/api/proposals/:id/sortition-amendments` | anyone |
| `POST` | `/api/proposals/:id/final-text` | member |

## analytics

`server/routers/analytics.ts` — 3 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/analytics/overview` | anyone |
| `GET` | `/api/analytics/activity-trends` | anyone |
| `GET` | `/api/analytics/communities` | anyone |

## communities

`server/routers/communities.ts` — 13 endpoints

| Method | Path | Who may call |
|---|---|---|
| `PUT` | `/api/communities/:id/pin` | member |
| `GET` | `/api/communities` | anyone |
| `POST` | `/api/communities` | member |
| `GET` | `/api/communities/:id` | anyone |
| `GET` | `/api/communities/:id/summary` | anyone |
| `PATCH` | `/api/communities/:id` | member |
| `GET` | `/api/communities/:id/setting-votes` | anyone |
| `PUT` | `/api/communities/:id/setting-votes/:settingKey` | member |
| `DELETE` | `/api/communities/:id/setting-votes/:settingKey` | member |
| `POST` | `/api/communities/:id/sortition` | member |
| `GET` | `/api/communities/:id/sortition/preview` | member |
| `GET` | `/api/communities/:id/sortition` | member |
| `GET` | `/api/communities/:id/democracy-score` | anyone |

## community-forum

`server/routers/community-forum.ts` — 12 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/communities/:id/posts` | anyone |
| `GET` | `/api/communities/:id/posts/:postId` | anyone |
| `POST` | `/api/communities/:id/posts` | member, consent given |
| `PATCH` | `/api/communities/:id/posts/:postId` | member |
| `DELETE` | `/api/communities/:id/posts/:postId` | member |
| `POST` | `/api/communities/:id/posts/:postId/vote` | member |
| `POST` | `/api/communities/:id/posts/:postId/flag` | member |
| `POST` | `/api/communities/:id/posts/:postId/hide` | member |
| `POST` | `/api/communities/:id/posts/:postId/unhide` | member |
| `POST` | `/api/communities/:id/posts/:postId/pin` | member |
| `GET` | `/api/communities/:id/posts/:postId/draft` | member |
| `POST` | `/api/communities/:id/posts/:postId/link-proposal` | member |

## community-media

`server/routers/community-media.ts` — 4 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/communities/:id/media` | anyone |
| `GET` | `/api/communities/:id/media` | anyone |
| `PATCH` | `/api/communities/:id/media/:mid` | member |
| `DELETE` | `/api/communities/:id/media/:mid` | member |

## community-members

`server/routers/community-members.ts` — 12 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/communities/:id/members` | anyone |
| `POST` | `/api/communities/:id/members` | member |
| `GET` | `/api/communities/:id/join-requests` | member |
| `POST` | `/api/communities/:id/join-requests/:requestId/:decision` | member |
| `POST` | `/api/communities/:id/invites` | member |
| `GET` | `/api/communities/:id/invites` | member |
| `DELETE` | `/api/communities/:id/invites/:inviteId` | member |
| `GET` | `/api/communities/:id/my-invite` | member |
| `GET` | `/api/invites/:token` | anyone |
| `POST` | `/api/invites/:token/accept` | member |
| `DELETE` | `/api/communities/:id/members` | member |
| `PATCH` | `/api/communities/:id/members/:userId` | member |

## community-removals

`server/routers/community-removals.ts` — 7 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/communities/:id/removals` | member |
| `POST` | `/api/communities/:id/members/:userId/remove` | member |
| `POST` | `/api/communities/:id/removals/:removalId/lift` | member |
| `POST` | `/api/communities/:id/removal-votes` | member |
| `POST` | `/api/communities/:id/removal-votes/:voteId/ballot` | member |
| `PUT` | `/api/communities/:id/removal-votes/:voteId/response` | member |
| `DELETE` | `/api/communities/:id/removal-votes/:voteId` | member |

## content-notices

`server/routers/content-notices.ts` — 6 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/content-notices` | anyone |
| `POST` | `/api/content-notices/status` | anyone |
| `POST` | `/api/content-notices/review` | anyone |
| `GET` | `/api/admin/content-notices` | platform admin |
| `PATCH` | `/api/admin/content-notices/:reference` | platform admin |
| `POST` | `/api/admin/content-notices/:reference/retry-email` | platform admin |

## debate

`server/routers/debate.ts` — 8 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals/:id/arguments` | anyone |
| `POST` | `/api/proposals/:id/arguments` | member, consent given |
| `POST` | `/api/arguments/:id/support` | member |
| `POST` | `/api/arguments/:id/oppose` | member |
| `GET` | `/api/proposals/:id/debate` | anyone |
| `GET` | `/api/proposals/:id/debate/stats` | anyone |
| `POST` | `/api/proposals/:id/debate` | member, consent given |
| `POST` | `/api/debate/:id/vote` | member |

## discord

`server/routers/discord.ts` — 7 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/auth/providers` | anyone |
| `GET` | `/auth/discord` | anyone |
| `GET` | `/auth/discord/callback` | anyone |
| `GET` | `/api/communities/:id/discord` | member |
| `PUT` | `/api/communities/:id/discord` | member |
| `POST` | `/api/communities/:id/discord/test` | member |
| `DELETE` | `/api/communities/:id/discord` | member |

## discovery

`server/routers/discovery.ts` — 15 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/bookmarks` | member |
| `POST` | `/api/bookmarks/toggle` | member |
| `GET` | `/api/achievements` | anyone |
| `GET` | `/api/communities/:id/meetings` | anyone |
| `GET` | `/api/me/meetings` | member |
| `POST` | `/api/communities/:id/meetings` | member, consent given |
| `POST` | `/api/meetings/:id/rsvp` | member, consent given |
| `PATCH` | `/api/communities/:id/appearance` | member, consent given |
| `POST` | `/api/communities/:id/image` | anyone |
| `DELETE` | `/api/communities/:id/image` | member, consent given |
| `GET` | `/api/communities/:id/activity` | anyone |
| `GET` | `/api/communities/:id/tags` | anyone |
| `POST` | `/api/newsletter/subscribe` | anyone |
| `GET` | `/api/newsletter/confirm` | anyone |
| `POST` | `/api/newsletter/unsubscribe` | anyone |

## economy

`server/routers/economy.ts` — 7 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/economy/schedule` | anyone |
| `GET` | `/api/economy/treasury` | anyone |
| `GET` | `/api/me/points` | member |
| `POST` | `/api/me/points/redeem` | member |
| `GET` | `/api/me/redemptions` | member |
| `GET` | `/api/admin/redemptions` | platform admin |
| `POST` | `/api/admin/redemptions/:id` | platform admin |

## email-prefs

`server/routers/email-prefs.ts` — 4 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/email-preferences` | member |
| `PUT` | `/api/email-preferences` | member |
| `GET` | `/api/unsubscribe` | anyone |
| `POST` | `/api/unsubscribe` | anyone |

## livekit

`server/routers/livekit.ts` — 13 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/livekit/my-rooms` | member |
| `GET` | `/api/livekit/config` | anyone |
| `GET` | `/api/communities/:id/rooms` | anyone |
| `GET` | `/api/communities/:id/rooms/history` | anyone |
| `GET` | `/api/livekit/rooms/:id` | member |
| `POST` | `/api/livekit/rooms/:id/leave` | anyone |
| `POST` | `/api/communities/:id/rooms` | member |
| `GET` | `/api/sortition/:bodyId/room` | member |
| `POST` | `/api/sortition/:bodyId/room` | member |
| `POST` | `/api/livekit/rooms/:id/token` | member |
| `GET` | `/api/livekit/rooms/:id/presence` | member |
| `GET` | `/api/livekit/rooms/:id/ics` | anyone |
| `PATCH` | `/api/livekit/rooms/:id` | member |

## media

`server/routers/media.ts` — 9 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals/:id/scripts/:kind` | member |
| `POST` | `/api/proposals/:id/media` | anyone |
| `GET` | `/api/proposals/:id/media` | anyone |
| `GET` | `/api/proposals/:id/media/:mid/download` | anyone |
| `PATCH` | `/api/proposals/:id/media/:mid` | member |
| `DELETE` | `/api/proposals/:id/media/:mid` | member |
| `GET` | `/api/feed` | anyone |
| `GET` | `/api/activity-feed` | anyone |
| `GET` | `/p/:pid/:kind/:mid` | anyone |

## misc

`server/routers/misc.ts` — 12 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/proposals/:id` | anyone |
| `GET` | `/surveys/:id` | anyone |
| `GET` | `/communities/:id` | anyone |
| `GET` | `/api/android/download` | member |
| `POST` | `/api/contact` | anyone |
| `POST` | `/api/feedback` | member |
| `GET` | `/api/health` | anyone |
| `GET` | `/api/ready` | anyone |
| `GET` | `/admin/feedback-review` | platform admin |
| `GET` | `/api/admin/feedback-triage` | platform admin |
| `PUT` | `/api/admin/feedback-triage/:key` | platform admin |
| `POST` | `/api/admin/feedback-topics` | platform admin |

## notifications

`server/routers/notifications.ts` — 9 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/sortition-notifications` | member |
| `GET` | `/api/sortition-notifications/unread-count` | member |
| `POST` | `/api/sortition-notifications/:id/read` | member |
| `GET` | `/api/sortition-notifications/stream` | member |
| `POST` | `/api/sortition-notifications/mark-all-read` | member |
| `DELETE` | `/api/sortition-notifications/:id` | member |
| `DELETE` | `/api/sortition-notifications` | member |
| `GET` | `/api/notification-preferences` | member |
| `PATCH` | `/api/notification-preferences` | member |

## password-reset

`server/routers/password-reset.ts` — 4 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/admin/accounts/:userId/reset-link` | platform admin |
| `POST` | `/api/password-reset/request` | anyone |
| `POST` | `/api/password-reset/check` | anyone |
| `POST` | `/api/password-reset` | anyone |

## platform

`server/routers/platform.ts` — 4 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/platform-settings` | member |
| `PUT` | `/api/platform-settings` | platform admin |
| `PATCH` | `/api/platform-settings` | platform admin |
| `GET` | `/api/search` | member |

## proposal-lifecycle

`server/routers/proposal-lifecycle.ts` — 7 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/proposals/:id/submit` | member |
| `POST` | `/api/proposals/:id/final-review/accept` | member |
| `POST` | `/api/proposals/:id/final-review/refine` | member |
| `GET` | `/api/proposals/:id/final-review` | anyone |
| `POST` | `/api/proposals/:id/finalize` | member |
| `POST` | `/api/proposals/:id/transition` | member |
| `POST` | `/api/proposals/:id/revalidate` | member |

## proposal-options

`server/routers/proposal-options.ts` — 3 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals/:id/options` | anyone |
| `POST` | `/api/proposals/:id/options` | member, consent given |
| `DELETE` | `/api/proposals/:id/options/:optionId` | member |

## proposal-sortition

`server/routers/proposal-sortition.ts` — 5 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals/:id/attendance` | member |
| `POST` | `/api/proposals/:id/attendance` | member |
| `GET` | `/api/proposals/:id/sortition-body` | anyone |
| `GET` | `/api/proposals/:id/merge-preview` | anyone |
| `POST` | `/api/proposals/:id/merge` | member |

## proposal-voting

`server/routers/proposal-voting.ts` — 12 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/proposals/:id/support` | member, consent given |
| `GET` | `/api/proposals/:id/support` | anyone |
| `POST` | `/api/proposals/:id/vote` | member, consent given |
| `GET` | `/api/proposals/:id/blind-key` | anyone |
| `POST` | `/api/proposals/:id/blind-sign` | member, consent given |
| `POST` | `/api/proposals/:id/anonymous-vote` | anyone |
| `GET` | `/api/proposals/:id/receipt-inclusion` | anyone |
| `GET` | `/api/proposals/:id/verify-receipt` | anyone |
| `GET` | `/api/proposals/:id/election/proof` | anyone |
| `GET` | `/api/proposals/:id/election/anchors` | anyone |
| `GET` | `/api/proposals/:id/election/verify` | anyone |
| `GET` | `/api/proposals/:id/vote-results` | anyone |

## proposals

`server/routers/proposals.ts` — 10 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/proposals` | anyone |
| `GET` | `/api/communities/:communityId/proposals` | anyone |
| `POST` | `/api/communities/:communityId/proposals` | member, consent given |
| `GET` | `/api/proposals/:id` | anyone |
| `PATCH` | `/api/proposals/:id` | member |
| `POST` | `/api/proposals/document-text` | member |
| `POST` | `/api/proposals/statute-structure` | member |
| `POST` | `/api/proposals/compile` | member |
| `DELETE` | `/api/proposals/:id` | member |
| `POST` | `/api/proposals/:id/withdraw` | member |

## push

`server/routers/push.ts` — 3 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/push/public-key` | anyone |
| `POST` | `/api/push/subscribe` | member |
| `DELETE` | `/api/push/subscribe` | member |

## registration

`server/routers/registration.ts` — 3 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/register` | anyone |
| `POST` | `/api/email-verification/verify` | anyone |
| `POST` | `/api/email-verification/resend` | member |

## session

`server/routers/session.ts` — 5 endpoints

| Method | Path | Who may call |
|---|---|---|
| `POST` | `/api/login` | anyone |
| `POST` | `/api/logout` | anyone |
| `GET` | `/auth/google` | anyone |
| `GET` | `/auth/google/callback` | anyone |
| `POST` | `/api/auth/mobile-exchange` | anyone |

## sortition

`server/routers/sortition.ts` — 7 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/sortition/my-bodies` | member |
| `GET` | `/api/sortition/:bodyId/ceremony` | member |
| `GET` | `/api/sortition/:bodyId` | member |
| `POST` | `/api/sortition/:bodyId/complete` | member |
| `GET` | `/api/sortition/assignments/:id` | member |
| `POST` | `/api/sortition/assignments/:id/score` | member |
| `POST` | `/api/sortition/:bodyId/synthesize` | member |

## surveys

`server/routers/surveys.ts` — 20 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/panel/enroll/key` | member |
| `POST` | `/api/panel/enroll/sign` | member |
| `POST` | `/api/panel/register` | anyone |
| `GET` | `/api/panel/me` | anyone |
| `PUT` | `/api/panel/profile` | anyone |
| `POST` | `/api/surveys` | member |
| `GET` | `/api/surveys` | anyone |
| `GET` | `/api/surveys/:id` | anyone |
| `PATCH` | `/api/surveys/:id` | member |
| `POST` | `/api/surveys/:id/field` | member |
| `POST` | `/api/surveys/:id/close` | member |
| `GET` | `/api/surveys/:id/instrument` | anyone |
| `POST` | `/api/surveys/:id/respond` | anyone |
| `POST` | `/api/surveys/:id/claim` | member |
| `GET` | `/api/surveys/:id/results` | anyone |
| `GET` | `/api/surveys/:id/methodology` | anyone |
| `POST` | `/api/admin/surveys` | platform admin |
| `GET` | `/api/admin/question-bank` | platform admin |
| `POST` | `/api/admin/question-bank` | platform admin |
| `GET` | `/api/admin/surveys/trends` | platform admin |

## users

`server/routers/users.ts` — 8 endpoints

| Method | Path | Who may call |
|---|---|---|
| `GET` | `/api/consent/current` | anyone |
| `GET` | `/api/user/consent` | member |
| `POST` | `/api/user/consent/withdraw` | member |
| `POST` | `/api/user/consent/accept` | member |
| `GET` | `/api/user/data-export` | member |
| `POST` | `/api/user/erasure-request` | member |
| `GET` | `/api/admin/erasure-requests` | platform admin |
| `POST` | `/api/admin/erasure-requests/:id/process` | platform admin |
