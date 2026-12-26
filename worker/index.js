// The budget website: serves the app behind a passcode and keeps one shared copy of the data in D1.
import APP from '../budgettracker.html';
import LOGIN from './login.html';

const YEAR = 365 * 864e5;
const WINDOW = 15 * 60e3;   // wrong passcodes are counted over 15 minutes
const MAX_PER_IP = 10;
const MAX_TOTAL = 100;
const MAX_BYTES = 1.5e6;    // D1 rows hold at most 2 MB
const MIN_PASS = 8;
// Widget inbox: entries wait here until you add them in the app
const INBOX_MAX = 100;            // pending entries at most
const INBOX_PER_IP = 60;          // sends per IP per 15 minutes
const INBOX_TOTAL = 200;          // sends from everyone per 15 minutes
const CATS = ['food', 'shop', 'serv', 'ent', 'travel', 'care', 'subs', 'charity', 'med'];

const enc = new TextEncoder();

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'self'; "
  + "connect-src 'self' https://script.google.com https://script.googleusercontent.com; "
  + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const COMMON = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...COMMON, 'content-type': 'application/json', ...headers } });

const page = (html, headers = {}) =>
  new Response(html, { headers: { ...COMMON, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP, ...headers } });

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function hmac(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}

// Compares in constant time. Both sides are hashed first, so their lengths always match.
async function equal(env, a, b) {
  const x = await hmac(env, a), y = await hmac(env, b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const passHash = (env, salt, pass) => hmac(env, `pass.${salt}.${pass}`);
const getConfig = env => env.DB.prepare('SELECT salt, pass FROM config').first();

// Sessions are signed with the passcode hash, so changing the passcode signs every other device out.
async function sessionCookie(env, hash) {
  const exp = Date.now() + YEAR;
  const sig = await hmac(env, `session.${exp}.${hash}`);
  return { 'set-cookie': `s=${exp}.${sig}; Path=/; Max-Age=${YEAR / 1000}; HttpOnly; Secure; SameSite=Strict` };
}

async function signedIn(req, env, cfg) {
  if (!cfg) return false;
  const m = /(?:^|;\s*)s=(\d+)\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.get('cookie') || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  return equal(env, m[2], await hmac(env, `session.${m[1]}.${cfg.pass}`));
}

// Counts the attempt before checking it, so parallel guesses can't slip past the limit.
async function tooMany(req, env, prefix = '', perIp = MAX_PER_IP, total = MAX_TOTAL) {
  const now = Date.now();
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const bump = who => env.DB.prepare(
    `INSERT INTO attempts (who, n, until) VALUES (?1, 1, ?2)
     ON CONFLICT (who) DO UPDATE SET n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END,
                                     until = CASE WHEN until < ?3 THEN ?2 ELSE until END
     RETURNING n`).bind(who, now + WINDOW, now);
  const [mine, all] = await env.DB.batch([
    bump(prefix + 'ip:' + ip), bump(prefix + 'all'),
    env.DB.prepare("DELETE FROM attempts WHERE until < ?").bind(now),
  ]);
  return mine.results[0].n > perIp || all.results[0].n > total;
}

// A right passcode shouldn't count towards the limit
const clearAttempts = (req, env) =>
  env.DB.prepare('DELETE FROM attempts WHERE who = ?').bind('ip:' + (req.headers.get('cf-connecting-ip') || 'unknown')).run();

const validPass = p => typeof p === 'string' && p.length >= MIN_PASS && p.length <= 200;

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BYTES) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : null;
  } catch { return null; }
}

// The home screen widget can't hold the passcode, so it can only drop entries into an inbox.
// Nothing reaches the budget until you add them in the signed-in app. Each send returns an id
// that lets the widget take back that one entry while it's still waiting.
async function inbox(req, env, path) {
  const body = await readBody(req);
  if (!body) return json({ error: 'Bad request' }, 400);
  if (path === '/api/inbox/undo') {
    const id = String(body.id || '');
    if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: 'Bad request' }, 400);
    const r = await env.DB.prepare('DELETE FROM inbox WHERE id = ?').bind(id).run();
    return json({ ok: true, removed: r.meta.changes });
  }
  const amt = Math.round(Number(body.amt) * 100) / 100;
  if (!(amt > 0 && amt <= 10000)) return json({ error: 'Amount must be between $0.01 and $10,000' }, 400);
  if (!CATS.includes(body.cat)) return json({ error: 'Unknown category' }, 400);
  const sub = typeof body.sub === 'string' ? body.sub.trim().slice(0, 40) : '';
  if (await tooMany(req, env, 'inbox:', INBOX_PER_IP, INBOX_TOTAL)) return json({ error: 'Too many entries. Wait 15 minutes.' }, 429);
  const id = crypto.randomUUID();
  const r = await env.DB.prepare(
    'INSERT INTO inbox (id, amt, cat, sub, at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT COUNT(*) FROM inbox) < ?6')
    .bind(id, amt, body.cat, sub, Date.now(), INBOX_MAX).run();
  if (!r.meta.changes) return json({ error: 'The inbox is full. Open the app to add what is waiting.' }, 409);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM inbox').first();
  return json({ ok: true, id, waiting: n });
}

async function api(req, env, path) {
  const method = req.method;
  if ((path === '/api/inbox' || path === '/api/inbox/undo') && method === 'POST') return inbox(req, env, path);
  if (method !== 'GET' && req.headers.get('origin') !== new URL(req.url).origin) return json({ error: 'Wrong origin' }, 403);
  const cfg = await getConfig(env);
  const body = method === 'GET' ? {} : await readBody(req);
  if (!body) return json({ error: 'Bad request' }, 400);

  if (path === '/api/setup' && method === 'POST') {
    if (cfg) return json({ error: 'This site is already set up. Sign in with your passcode.' }, 409);
    if (await tooMany(req, env)) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
    if (!(await equal(env, String(body.key || ''), env.SETUP_KEY))) return json({ error: "That setup link isn't right." }, 403);
    if (!validPass(body.pass)) return json({ error: `Use at least ${MIN_PASS} characters.` }, 400);
    const salt = crypto.randomUUID(), hash = await passHash(env, salt, body.pass);
    const r = await env.DB.prepare('INSERT OR IGNORE INTO config (id, salt, pass) VALUES (1, ?, ?)').bind(salt, hash).run();
    if (!r.meta.changes) return json({ error: 'This site is already set up.' }, 409);
    await clearAttempts(req, env);
    return json({ ok: true }, 200, await sessionCookie(env, hash));
  }

  if (path === '/api/login' && method === 'POST') {
    if (!cfg) return json({ error: 'Open your setup link first to choose a passcode.' }, 409);
    if (await tooMany(req, env)) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
    if (!(await equal(env, await passHash(env, cfg.salt, String(body.pass || '')), cfg.pass))) return json({ error: 'Wrong passcode.' }, 403);
    await clearAttempts(req, env);
    return json({ ok: true }, 200, await sessionCookie(env, cfg.pass));
  }

  if (path === '/api/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': 's=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict' });
  }

  if (!(await signedIn(req, env, cfg))) return json({ error: 'Signed out' }, 401);

  if (path === '/api/passcode' && method === 'POST') {
    if (await tooMany(req, env)) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
    if (!(await equal(env, await passHash(env, cfg.salt, String(body.old || '')), cfg.pass))) return json({ error: "The current passcode isn't right." }, 403);
    if (!validPass(body.pass)) return json({ error: `Use at least ${MIN_PASS} characters.` }, 400);
    const salt = crypto.randomUUID(), hash = await passHash(env, salt, body.pass);
    await env.DB.prepare('UPDATE config SET salt = ?, pass = ? WHERE id = 1').bind(salt, hash).run();
    await clearAttempts(req, env);
    return json({ ok: true }, 200, await sessionCookie(env, hash));
  }

  const current = async () => {
    const row = await env.DB.prepare('SELECT rev, data FROM budget WHERE id = 1').first();
    return { rev: row.rev, data: row.data ? JSON.parse(row.data) : null };
  };

  if (path === '/api/inbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, amt, cat, sub, at FROM inbox ORDER BY at').all();
    return json({ entries: results });
  }

  // The app has added these to the budget (or you discarded them)
  if (path === '/api/inbox/clear' && method === 'POST') {
    const ids = Array.isArray(body.ids) ? body.ids.filter(x => typeof x === 'string').slice(0, INBOX_MAX) : [];
    if (ids.length) await env.DB.batch(ids.map(id => env.DB.prepare('DELETE FROM inbox WHERE id = ?').bind(id)));
    return json({ ok: true });
  }

  if (path === '/api/state' && method === 'GET') {
    const now = await current();
    const have = new URL(req.url).searchParams.get('rev');
    return json(have === String(now.rev) ? { rev: now.rev, same: true } : now);
  }

  // Saves only if nobody else saved since the version this device last saw. Otherwise the
  // device gets the newer copy back, merges its own changes in and tries again.
  if (path === '/api/state' && method === 'PUT') {
    if (!Number.isInteger(body.rev) || !body.data || !Array.isArray(body.data.entries)) return json({ error: 'Not budget data' }, 400);
    const r = await env.DB.prepare('UPDATE budget SET rev = rev + 1, data = ?, updated = ? WHERE id = 1 AND rev = ?')
      .bind(JSON.stringify(body.data), Date.now(), body.rev).run();
    return r.meta.changes ? json({ rev: body.rev + 1 }) : json(await current(), 409);
  }

  return json({ error: 'Not found' }, 404);
}

// Lets the app open without a connection. Only the signed-in app page is kept, never the sign-in page.
const SERVICE_WORKER = `
const CACHE = 'budget-app';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.mode !== 'navigate' || url.pathname !== '/') return;
  e.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match('/');
    const live = fetch(e.request).then(async r => {
      if (r.headers.get('x-budget-app')) await (await caches.open(CACHE)).put('/', r.clone());
      return r;
    });
    if (!cached) return live;
    live.catch(() => {});
    const slow = new Promise(res => setTimeout(() => res(cached), 4000));
    return Promise.race([live.catch(() => cached), slow]);
  })());
});
`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(req, env, url.pathname); }
      catch (e) { console.error(e); return json({ error: 'Something went wrong on the server' }, 500); }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    if (url.pathname === '/budgettracker.html') return Response.redirect(url.origin + '/' + url.search, 302);
    if (url.pathname === '/sw.js') return new Response(SERVICE_WORKER, { headers: { ...COMMON, 'content-type': 'text/javascript' } });
    if (url.pathname !== '/') return new Response('Not found', { status: 404, headers: COMMON });
    if (!(await signedIn(req, env, await getConfig(env)))) return page(LOGIN);
    // The attribute tells the app it's on the synced site
    return page(APP.replace('<html lang="en">', '<html lang="en" data-sync="1">'), { 'x-budget-app': '1' });
  },
};
