/**
 * Acts as two members against a running server, over HTTP: sign up, create a
 * community, create and open each kind of vote, amend, vote anonymously, try
 * to vote twice, post in the forum, export data, sign out.
 *
 *   SMOKE_BASE_URL=http://localhost:3000 npx tsx scripts/smoke-http.mts
 *
 * It creates real accounts and a real community on that server, so point it
 * at a scratch database. Exits 1 if any step fails.
 *
 * With SMOKE_PROMOTE_ADMIN=1 and DATABASE_URL set it also makes its own first
 * account an administrator, directly in the database, and runs the polling
 * flow that only an administrator can start.
 */
const BASE = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:3000";
function client() {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const take = (res) => { for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); } };
  return async function call(method, path, body) {
    if (![...jar.keys()].some((k) => /csrf/i.test(k))) take(await fetch(BASE + '/api/csrf', { headers: { cookie: cookie() } }));
    const csrf = [...jar].find(([k]) => /csrf/i.test(k))?.[1] ?? '';
    const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', cookie: cookie(), 'x-csrf-token': decodeURIComponent(csrf) }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    take(res);
    let json = null; const text = await res.text(); try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
}
const results = [];
const step = (name, r, ok = (x) => x.status >= 200 && x.status < 300) => {
  const pass = ok(r); results.push(pass);
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${String(r.status).padEnd(4)} ${name}${pass ? '' : '  → ' + (r.json?.message ?? r.text.slice(0, 120))}`);
  return r;
};
const consentInfo = await (await fetch(BASE + '/api/consent/current')).json();
const consent = { version: consentInfo.version, locale: 'en' };
const stamp = Date.now().toString(36);
const A = client(), B = client();
step('register founder', await A('POST', '/api/register', { username: `anna${stamp}`, email: `anna${stamp}@example.org`, name: 'Anna Founder', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }));
step('register second member', await B('POST', '/api/register', { username: `boris${stamp}`, email: `boris${stamp}@example.org`, name: 'Boris Member', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }));
step('a handle that differs only in case is refused', await client()('POST', '/api/register', { username: `ANNA${stamp}`, email: `other${stamp}@example.org`, name: 'Anna Founder', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }), (r) => r.status === 400);
step('an address that differs only in case is refused', await client()('POST', '/api/register', { username: `carla${stamp}`, email: `ANNA${stamp}@Example.org`, name: 'Anna Founder', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }), (r) => r.status === 400);
step('who am I', await A('GET', '/api/user'));
const comm = step('create community', await A('POST', '/api/communities', { name: `Riverside Tenants ${stamp}`, description: 'Tenants of the Riverside building', type: 'managed' }));
const cid = comm.json?.id;
step('second member joins', await B('POST', `/api/communities/${cid}/members`));
step('list members', await A('GET', `/api/communities/${cid}/members`), (r) => r.status === 200 && (r.json?.length ?? r.json?.members?.length) >= 2);
step('community page data', await B('GET', `/api/communities/${cid}`));
step('constitution', await B('GET', `/api/communities/${cid}/constitution`));
const mk = async (name, body) => step(`create ${name}`, await A('POST', `/api/communities/${cid}/proposals`, body));
const decision = await mk('decision (direct to vote)', { kind: 'decision', track: 'vote', question: 'Shall we repair the roof this year?', solution: 'Repair the roof this year with a one-off contribution from every flat, split by floor area.', category: 'infrastructure', votingDurationHours: 48 });
const delib = await mk('decision (with co-drafting)', { kind: 'decision', track: 'deliberation', question: 'How should we pay for the roof repair?', solution: 'A one-off contribution from every flat, split by floor area.', category: 'economy', votingDurationHours: 48, deliberationDurationHours: 48 });
const statute = await mk('statute', { kind: 'statute', track: 'deliberation', question: 'Adopt the association statute', solution: 'STATUTE\n\nArticle 1 - Name\nRiverside Tenants.\n\nArticle 2 - Purpose\nTo look after the building.\n\nArticle 3 - Dues\nTen euros a month.', category: 'governance', votingDurationHours: 96, deliberationDurationHours: 48 });
const election = await mk('election', { kind: 'election', track: 'vote', question: 'Who will be treasurer for 2027?', category: 'governance', votingDurationHours: 72, ballotOptions: ['Anna Founder', 'Boris Member'] });
const poll = await mk('poll', { kind: 'poll', track: 'vote', question: 'Which evening suits the general meeting?', category: 'other', votingDurationHours: 48, ballotOptions: ['Tuesday', 'Thursday'] });
for (const [name, p] of [['decision', decision], ['co-drafted decision', delib], ['statute', statute], ['election', election], ['poll', poll]]) {
  if (!p.json?.id) continue;
  const s = step(`open ${name}`, await A('POST', `/api/proposals/${p.json.id}/submit`));
  const g = await B('GET', `/api/proposals/${p.json.id}`);
  step(`  ${name} visible to the other member, status=${g.json?.status ?? g.json?.proposal?.status}`, g);
}
if (delib.json?.id) {
  const am = step('second member files an amendment', await B('POST', `/api/proposals/${delib.json.id}/amendments`, { type: 'improvement', text: 'Let households pay the contribution in six monthly instalments.' }));
  step('list amendments', await A('GET', `/api/proposals/${delib.json.id}/amendments`));
  // The discussion under a proposal being co-drafted.
  const thread = step('discussion: a member starts a thread', await B('POST', `/api/proposals/${delib.json.id}/debate`, { content: 'Could the instalments start after the summer?' }), (r) => r.status === 201);
  step('discussion: another replies', await A('POST', `/api/proposals/${delib.json.id}/debate`, { content: 'Yes, from September.', parentId: thread.json?.id }), (r) => r.status === 201);
  step('discussion: an upvote counts once', await A('POST', `/api/debate/${thread.json?.id}/vote`, { direction: 'up' }), (r) => r.status === 200 && r.json?.upvotes === 1 && r.json?.downvotes === 0);
  step('discussion: switching to a downvote moves it', await A('POST', `/api/debate/${thread.json?.id}/vote`, { direction: 'down' }), (r) => r.status === 200 && r.json?.upvotes === 0 && r.json?.downvotes === 1);
  step('discussion: the same arrow again withdraws it', await A('POST', `/api/debate/${thread.json?.id}/vote`, { direction: 'down' }), (r) => r.status === 200 && r.json?.upvotes === 0 && r.json?.downvotes === 0);
  step('discussion: the tree and its totals', await B('GET', `/api/proposals/${delib.json.id}/debate/stats`), (r) => r.status === 200 && r.json?.totalThreads === 2);
}
if (decision.json?.id) {
  const key = step('ballot box public key (anonymous voting)', await B('GET', `/api/proposals/${decision.json.id}/blind-key`));
  step('ballot box verification', await B('GET', `/api/proposals/${decision.json.id}/election/verify`));
}
if (decision.json?.id) {
  const pid = decision.json.id;
  const { blind, unblind, bytesToBase64 } = await import('../shared/blind-sig.ts');
  const cast = async (who, name, choice) => {
    const key = (await who('GET', `/api/proposals/${pid}/blind-key`)).json;
    const req = await blind(key, Date.now());
    const signed = step(`${name}: server blind-signs a ballot token`, await who('POST', `/api/proposals/${pid}/blind-sign`, { blindedToken: req.blinded }));
    const sig = await unblind(signed.json.signature, req.token, req.preparedMsg, req.blindingFactor, key);
    const ballot = { token: bytesToBase64(req.token), preparedMsg: bytesToBase64(req.preparedMsg), signature: sig, choice };
    const anon = client(); // no session: the ballot is cast without identity
    step(`${name}: casts "${choice}" anonymously`, await anon('POST', `/api/proposals/${pid}/anonymous-vote`, ballot));
    return { ballot, who };
  };
  const a = await cast(A, 'founder', 'yes');
  await cast(B, 'second member', 'no');
  step('the same ballot token cannot vote twice', await client()('POST', `/api/proposals/${pid}/anonymous-vote`, { ...a.ballot, choice: 'no' }), (r) => r.status === 409);
  // One signature is good for one token. A fresh token next to a signature
  // that is valid for another must not count as a new ballot.
  const forgedToken = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)).reduce((bytes, b, i) => { bytes[i] = b; return bytes; }, new Uint8Array(40)));
  step('a signature cannot be reused with a fresh token (no ballot stuffing)', await client()('POST', `/api/proposals/${pid}/anonymous-vote`, { ...a.ballot, token: forgedToken, choice: 'yes' }), (r) => r.status === 400);
  step('the count is still two ballots', await A('GET', `/api/proposals/${pid}/vote-results`), (r) => r.status === 200 && (r.json?.ballotCount ?? r.json?.total) === 2);
  step('a member cannot get a second ballot token', await A('POST', `/api/proposals/${pid}/blind-sign`, { blindedToken: (await blind((await A('GET', `/api/proposals/${pid}/blind-key`)).json, Date.now())).blinded }), (r) => r.status === 409);
  const verify = await B('GET', `/api/proposals/${pid}/election/verify`);
  step(`ballot box verifies after voting: ${JSON.stringify(verify.json).slice(0, 90)}`, verify);
  const after = await B('GET', `/api/proposals/${pid}`);
  console.log('     tally fields:', JSON.stringify(Object.fromEntries(Object.entries(after.json?.proposal ?? after.json ?? {}).filter(([k]) => /vote|tally|result|count/i.test(k)))).slice(0, 200));
}
const topic = step('forum: new topic', await B('POST', `/api/communities/${cid}/posts`, { title: 'Scaffolding dates', content: 'When does the scaffolding go up?' }));
step('forum: list topics', await A('GET', `/api/communities/${cid}/posts`));
step('proposals of the community', await B('GET', `/api/communities/${cid}/proposals`), (r) => r.status === 200);
step('feed', await B('GET', '/api/feed'));
step('notifications: the second member was told about new proposals and opened votes', await B('GET', '/api/sortition-notifications?limit=100'), (r) => r.status === 200 && ['new_proposal', 'vote_started'].every((type) => (r.json?.notifications ?? r.json ?? []).some((n) => n.type === type)));
step('unread count', await B('GET', '/api/sortition-notifications/unread-count'));
// Notification preferences take booleans and a number of hours, nothing else.
step('preferences: read', await B('GET', '/api/notification-preferences'), (r) => r.status === 200 && r.json?.vote_started === true);
step('preferences: switch one off', await B('PATCH', '/api/notification-preferences', { vote_started: false, reminder_hours_before: 12 }));
step('preferences: the change is stored', await B('GET', '/api/notification-preferences'), (r) => r.status === 200 && r.json?.vote_started === false && r.json?.reminder_hours_before === 12);
step('preferences: SQL in a value is refused', await B('PATCH', '/api/notification-preferences', { vote_started: `true; UPDATE users SET is_admin = true WHERE username = 'boris${stamp}'; --` }), (r) => r.status === 400);
step('preferences: and did not make the caller an administrator', await B('GET', '/api/user'), (r) => r.status === 200 && r.json?.isAdmin !== true);
step('preferences: an out-of-range number is refused', await B('PATCH', '/api/notification-preferences', { reminder_hours_before: -5 }), (r) => r.status === 400);
step('participation points', await B('GET', '/api/me/points'));
step('surveys list', await B('GET', '/api/surveys'));
// The administrator's polling flow needs an administrator. There is no HTTP
// path that makes one (on purpose), so this part runs only when the script is
// allowed to promote its own scratch account in the database.
if (process.env.SMOKE_PROMOTE_ADMIN === '1' && process.env.DATABASE_URL) {
  const pg = (await import('pg')).default;
  const sql = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await sql.connect();
  await sql.query('UPDATE users SET is_admin = true WHERE username = $1', [`anna${stamp}`]);
  await sql.end();
  const code = `smoke_${stamp}`;
  step('poll: add a question to the bank', await A('POST', '/api/admin/question-bank', { code, text: 'How satisfied are you with the building?', itemType: 'single_choice', options: ['Very', 'Somewhat', 'Not at all'] }));
  step('poll: a reworded question is a new version', await A('POST', '/api/admin/question-bank', { code, text: 'How satisfied are you with the building today?', itemType: 'single_choice', options: ['Very', 'Somewhat', 'Not at all'] }), (r) => r.status === 201 && r.json?.version === 2);
  step('poll: list the bank', await A('GET', '/api/admin/question-bank'), (r) => r.status === 200 && r.json.length >= 2);
  const poll = step('poll: create from the bank plus one own question', await A('POST', '/api/admin/surveys', { title: 'Building satisfaction', topicTag: 'building', bankCodes: [code], items: [{ text: 'Should the courtyard be repaved?', itemType: 'single_choice', options: ['Yes', 'No'], randomizeOptions: false, required: true }] }), (r) => r.status === 201 && r.json?.items?.length === 2);
  const pid = poll.json?.poll?.id;
  const own = poll.json?.items?.find((i) => !i.questionBankId);
  step('poll: a draft is hidden from other members', await B('GET', `/api/surveys/${pid}`), (r) => r.status === 404);
  step('poll: edit the draft', await A('PATCH', `/api/surveys/${pid}`, { title: 'Building satisfaction 2026', items: [{ id: own?.id, text: 'Should the courtyard be repaved this year?', options: ['Yes', 'No', 'Not sure'] }] }), (r) => r.status === 200 && r.json?.poll?.title === 'Building satisfaction 2026' && r.json?.items?.some((i) => i.options?.length === 3));
  step('poll: open it', await A('POST', `/api/surveys/${pid}/field`, {}), (r) => r.status === 200 && r.json?.poll?.status === 'live');
  step('poll: an open poll cannot be edited', await A('PATCH', `/api/surveys/${pid}`, { title: 'Changed after opening' }), (r) => r.status === 409);
  step('poll: now visible to members', await B('GET', `/api/surveys/${pid}`), (r) => r.status === 200);
  step('poll: answering needs a panel token', await B('GET', `/api/surveys/${pid}/instrument`), (r) => r.status === 401);
  step('poll: results stay closed to others while it runs', await B('GET', `/api/surveys/${pid}/results`), (r) => r.status === 403);
  step('poll: a made-up reward code is refused', await B('POST', `/api/surveys/${pid}/claim`, { claimCode: 'not-a-real-code' }), (r) => r.status === 404);
  // The anonymous panel, the way the browser does it: the member gets a
  // blind signature while signed in, then registers and answers with no
  // session at all, so the server never sees the token next to an account.
  {
    const { blind, unblind, bytesToBase64 } = await import('../shared/blind-sig.ts');
    const anon = async (method, path, body, token) => {
      const res = await fetch(BASE + path, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { 'x-panel-token': token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text };
    };
    const key = step('panel: enrollment key and consent text', await B('GET', '/api/panel/enroll/key'), (r) => r.status === 200 && r.json?.alreadyEnrolled === false);
    const req = await blind(key.json.publicKey, Date.now());
    const signBody = { blindedToken: req.blinded, consentVersion: key.json.consentVersion, consentLocale: 'en' };
    const signed = step('panel: blind signature for a signed-in member', await B('POST', '/api/panel/enroll/sign', signBody));
    step('panel: one enrollment per member', await B('POST', '/api/panel/enroll/sign', signBody), (r) => r.status === 409);
    const signature = await unblind(signed.json.signature, req.token, req.preparedMsg, req.blindingFactor, signed.json.publicKey);
    const token = bytesToBase64(req.token);
    const registration = {
      token, preparedMsg: bytesToBase64(req.preparedMsg), signature, sourceChannel: 'organic',
      profile: { ageBand: '35-44', gender: 'female', region: 'EL30', education: 'primary', urbanity: 'urban', pastVote2023: 'nd', benchmarks: { smoker: false, household_car: true, household_size: 3 } },
    };
    step('panel: register anonymously with the token and a profile', await anon('POST', '/api/panel/register', registration), (r) => r.status === 201);
    step('panel: the same token cannot register twice', await anon('POST', '/api/panel/register', registration), (r) => r.status === 409);
    step('panel: a forged signature is refused', await anon('POST', '/api/panel/register', { ...registration, token: bytesToBase64(new Uint8Array(40)) }), (r) => r.status === 403);
    step('panel: the token opens the panelist\'s own record', await anon('GET', '/api/panel/me', undefined, token), (r) => r.status === 200 && !!r.json?.profile);
    const instrument = step('panel: the poll\'s questions for this panelist', await anon('GET', `/api/surveys/${pid}/instrument`, undefined, token), (r) => r.status === 200 && r.json?.items?.length >= 2);
    const answers = (instrument.json?.items ?? []).map((item) => ({ itemId: item.id, value: item.options ? item.options[0].index : 'No comment', timeMs: 2500 }));
    // Answered within a second of being shown: recorded, but flagged as too fast and paid nothing.
    step('panel: an answer given too fast is recorded but fails the quality gate', await anon('POST', `/api/surveys/${pid}/respond`, { answers }, token), (r) => r.status === 201 && r.json?.qualityPassed === false && r.json?.claimCode === null);
    step('panel: answering twice is refused', await anon('POST', `/api/surveys/${pid}/respond`, { answers }, token), (r) => r.status === 409);
    step('panel: the poll counts one completed answer', await B('GET', `/api/surveys/${pid}`), (r) => r.status === 200 && r.json?.completion?.completed === 1 && r.json?.completion?.qualityPassed === 0);
  }
  step('poll: close it', await A('POST', `/api/surveys/${pid}/close`, {}), (r) => r.status === 200 && r.json?.poll?.status === 'closed');
  step('poll: results below the anonymity floor are suppressed', await B('GET', `/api/surveys/${pid}/results`), (r) => r.status === 200 && r.json?.suppressed === true);
  step('poll: methodology is published', await B('GET', `/api/surveys/${pid}/methodology`), (r) => r.status === 200);
  step('poll: trend of the bank question', await A('GET', `/api/admin/surveys/trends?code=${code}`), (r) => r.status === 200);
  step('poll: admin routes are refused to members', await B('GET', '/api/admin/question-bank'), (r) => r.status === 401 || r.status === 403);
}
step('my data export', await B('GET', '/api/user/data-export'));
// Removing a member: by an admin in a managed community, by a vote of the
// members in an autonomous one.
const E = client();
step('register a member who will be removed', await E('POST', '/api/register', { username: `elias${stamp}`, email: `elias${stamp}@example.org`, name: 'Anna Founder', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }));
const eid = (await E('GET', '/api/user')).json?.id;
step('removal: they join the managed community', await E('POST', `/api/communities/${cid}/members`));
step('removal: a member cannot remove another', await B('POST', `/api/communities/${cid}/members/${eid}/remove`, { reason: 'Repeatedly ignored the house rules' }), (r) => r.status === 403);
step('removal: the founder removes them, with a reason', await A('POST', `/api/communities/${cid}/members/${eid}/remove`, { reason: 'Repeatedly ignored the house rules' }), (r) => r.status === 200 && !!r.json?.rejoinAfter);
step('removal: they cannot rejoin during the waiting period', await E('POST', `/api/communities/${cid}/members`), (r) => r.status === 403);
const log = step('removal: the log shows it to members', await A('GET', `/api/communities/${cid}/removals`), (r) => r.status === 200 && r.json?.removals?.some((x) => x.blocking));
step('removal: the founder lifts the waiting period', await A('POST', `/api/communities/${cid}/removals/${log.json?.removals?.[0]?.id}/lift`, {}));
step('removal: they can join again', await E('POST', `/api/communities/${cid}/members`));
const auto = step('removal: create a self-governed community', await A('POST', '/api/communities', { name: `Allotment Gardeners ${stamp}`, description: 'Plot holders', type: 'autonomous' }));
const aid = auto.json?.id;
step('removal: two members join it', await B('POST', `/api/communities/${aid}/members`));
step('removal: the second of them joins', await E('POST', `/api/communities/${aid}/members`));
step('removal: there the founder cannot remove directly', await A('POST', `/api/communities/${aid}/members/${eid}/remove`, { reason: 'Repeatedly ignored the house rules' }), (r) => r.status === 409);
const rv = step('removal: a member opens a vote', await A('POST', `/api/communities/${aid}/removal-votes`, { userId: eid, reason: 'Repeatedly ignored the house rules' }), (r) => r.status === 201);
step('removal: a second vote on the same member is refused', await B('POST', `/api/communities/${aid}/removal-votes`, { userId: eid, reason: 'Repeatedly ignored the house rules' }), (r) => r.status === 409);
step('removal: the member concerned cannot vote on it', await E('POST', `/api/communities/${aid}/removal-votes/${rv.json?.id}/ballot`, { choice: 'no' }), (r) => r.status === 403);
step('removal: they can answer the reason', await E('PUT', `/api/communities/${aid}/removal-votes/${rv.json?.id}/response`, { response: 'I was away for two of those weeks', text: 'I was away for two of those weeks' }));
step('removal: another member votes yes', await B('POST', `/api/communities/${aid}/removal-votes/${rv.json?.id}/ballot`, { choice: 'yes' }));
step('removal: the vote passed and they are out', await E('POST', `/api/communities/${aid}/members`), (r) => r.status === 403);
step('removal: the overview shows the passed vote', await A('GET', `/api/communities/${aid}/removals`), (r) => r.status === 200 && r.json?.votes?.some((v) => v.status === 'passed'));
const C = client();
step('register a member who will leave', await C('POST', '/api/register', { username: `dora${stamp}`, email: `dora${stamp}@example.org`, name: 'Anna Founder', password: 'Correct-Horse-Battery-9!', consent, locale: 'en' }));
step('delete own account', await C('DELETE', '/api/user'), (r) => r.status === 200 && r.json?.success === true);
step('a deleted account is signed out', await C('GET', '/api/user'), (r) => r.status === 401);
step('the freed handle cannot sign in', await client()('POST', '/api/login', { username: `dora${stamp}`, password: 'Correct-Horse-Battery-9!' }), (r) => r.status === 401);

// The member's own account, and getting back into it.
step('account: choose a language', await B('PUT', '/api/user/locale', { locale: 'en' }), (r) => r.status === 200 && r.json?.locale === 'en');
step('account: an unknown language is refused', await B('PUT', '/api/user/locale', { locale: 'xx' }), (r) => r.status === 400);
step('account: change the display name', await B('PUT', '/api/user/name', { name: 'Boris M.' }), (r) => r.status === 200);
step('account: a handle someone else has is refused', await B('PUT', '/api/user/username', { username: `ANNA${stamp}` }), (r) => r.status === 409);
step('account: change the handle', await B('PUT', '/api/user/username', { username: `boris2${stamp}` }), (r) => r.status === 200);
step('account: a second change must wait', await B('PUT', '/api/user/username', { username: `boris3${stamp}` }), (r) => r.status === 429);
step('recovery: asking for a reset link gives the same answer for any address', await client()('POST', '/api/password-reset/request', { email: `nobody${stamp}@example.org` }), (r) => r.status === 200);
step('recovery: a made-up link is not valid', await client()('POST', '/api/password-reset/check', { token: 'not-a-real-token' }), (r) => r.status === 200 && r.json?.valid === false);
step('recovery: and cannot set a password', await client()('POST', '/api/password-reset', { token: 'not-a-real-token', password: 'Another-Correct-Horse-7!' }), (r) => r.status === 400);
step('logout', await B('POST', '/api/logout'));
step('after logout, private data is refused', await B('GET', '/api/user'), (r) => r.status === 401);
step('sign in: a wrong password is refused', await B('POST', '/api/login', { username: `boris2${stamp}`, password: 'wrong-password' }), (r) => r.status === 401);
step('sign in: with the new handle and the right password', await B('POST', '/api/login', { username: `boris2${stamp}`, password: 'Correct-Horse-Battery-9!' }), (r) => r.status === 200);
step('sign in: also by email address', await client()('POST', '/api/login', { username: `boris${stamp}@example.org`, password: 'Correct-Horse-Battery-9!' }), (r) => r.status === 200);
step('sign in: the session is back', await B('GET', '/api/user'), (r) => r.status === 200 && r.json?.name === 'Boris M.' && r.json?.locale === 'en');

// The run above queued background work (notices to members, score
// recalculations, jury draws). Give the worker a moment, then ask the server
// how the queue stands: nothing may have failed for good.
await new Promise((resolve) => setTimeout(resolve, 12_000));
step('background jobs: the worker ran and none failed for good', await (async () => { const res = await fetch(BASE + '/api/ready'); const text = await res.text(); return { status: res.status, json: JSON.parse(text), text }; })(), (r) => r.status === 200 && r.json?.jobs?.failed === 0 && r.json?.jobs?.pending === 0);
console.log(`\n${results.filter(Boolean).length} of ${results.length} steps passed`);
if (results.some((ok) => !ok)) process.exit(1);
