/**
 * Acts as two members against a running server, over HTTP: sign up, create a
 * community, create and open each kind of vote, amend, vote anonymously, try
 * to vote twice, post in the forum, export data, sign out.
 *
 *   SMOKE_BASE_URL=http://localhost:3000 npx tsx scripts/smoke-http.mts
 *
 * It creates real accounts and a real community on that server, so point it
 * at a scratch database. Exits 1 if any step fails.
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
step('notifications', await B('GET', '/api/sortition-notifications'));
step('unread count', await B('GET', '/api/sortition-notifications/unread-count'));
step('participation points', await B('GET', '/api/me/points'));
step('surveys list', await B('GET', '/api/surveys'));
step('my data export', await B('GET', '/api/user/data-export'));
step('logout', await B('POST', '/api/logout'));
step('after logout, private data is refused', await B('GET', '/api/user'), (r) => r.status === 401);
console.log(`\n${results.filter(Boolean).length} of ${results.length} steps passed`);
if (results.some((ok) => !ok)) process.exit(1);
