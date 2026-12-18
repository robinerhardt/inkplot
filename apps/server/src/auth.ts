// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Optional login: one password for the whole server (INKPLOT_PASSWORD or INKPLOT_PASSWORD_FILE).
 *
 * - The password is never stored. At start-up it is turned into an scrypt key with a random salt
 *   for checking logins, and into a second scrypt key (salt kept in the sessions file) that tells
 *   whether the password changed since the sessions were made: a new password ends every session.
 * - A login gives a random 256-bit token in an HttpOnly, SameSite=Strict cookie (Secure over
 *   HTTPS). The server keeps only SHA-256 hashes of the tokens (sessions file, mode 0600), so a
 *   copy of the file logs nobody in. Sessions end after 30 days, on logout, or for every device
 *   at once with "log out everywhere".
 * - Failed logins are limited per client address and in total, so guessing stays slow even
 *   when addresses can be faked.
 * - Every /api/ route except health, the login state and login/logout needs a session. The app
 *   itself (HTML, scripts, styles) is public: it holds no user data.
 */
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { writeFileAtomic } from './store.js';

export const SESSION_COOKIE = 'inkplot_session';
export const SESSION_DAYS = 30;
export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_SESSIONS = 200;
const SCRYPT: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_BYTES = 32;
/** Failed logins counted over this window, per client address and in total. */
export const FAIL_WINDOW_MS = 15 * 60_000;
export const FAILS_PER_CLIENT = 10;
export const FAILS_TOTAL = 100;
/** Routes that work without a session. */
const PUBLIC_ROUTES = new Set(['/api/health', '/api/auth', '/api/auth/login', '/api/auth/logout']);
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const SESSIONS_FILE = 'auth-sessions.json';

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => scryptCallback(password, salt, KEY_BYTES, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))));
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * The login password from the environment: INKPLOT_PASSWORD or the first line of the file named
 * by INKPLOT_PASSWORD_FILE (Docker secrets). Null when neither is set: no login.
 */
export async function readPassword(env: NodeJS.ProcessEnv): Promise<string | null> {
  const direct = env.INKPLOT_PASSWORD;
  const file = env.INKPLOT_PASSWORD_FILE;
  if (direct && file) throw new Error('Set INKPLOT_PASSWORD or INKPLOT_PASSWORD_FILE, not both');
  let password: string;
  if (file) {
    const text = await fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      throw new Error(`INKPLOT_PASSWORD_FILE: cannot read ${file} (${e.code ?? e.message})`);
    });
    password = text.split(/\r?\n/)[0] ?? '';
  } else if (direct !== undefined && direct !== '') password = direct;
  else return null;
  if ([...password].length < MIN_PASSWORD_LENGTH) throw new Error(`The InkPlot password must have at least ${MIN_PASSWORD_LENGTH} characters`);
  if (password.length > MAX_PASSWORD_LENGTH) throw new Error(`The InkPlot password must have at most ${MAX_PASSWORD_LENGTH} characters`);
  return password;
}

/** INKPLOT_TRUST_PROXY: which proxies may say who the client is (X-Forwarded-For / -Proto / -Host). */
export function parseTrustProxy(value: string | undefined): boolean | string[] {
  const v = (value ?? '').trim();
  if (v === '' || v === 'false' || v === '0') return false;
  if (v === 'true' || v === '1') return true;
  const entries = v.split(',').map((s) => s.trim()).filter(Boolean);
  const ok = /^(loopback|linklocal|uniquelocal|[0-9.]+(\/\d{1,2})?|[0-9a-fA-F:]+(\/\d{1,3})?)$/;
  for (const e of entries) if (!ok.test(e)) throw new Error(`INKPLOT_TRUST_PROXY: "${e}" is not an address, a CIDR range, loopback, linklocal or uniquelocal`);
  return entries;
}

interface Session {
  created: number;
  expires: number;
}

interface SessionsFile {
  version: 1;
  /** Salt and scrypt key of the password the sessions were made with. */
  salt: string;
  check: string;
  /** SHA-256 of each token: the tokens themselves are never written. */
  sessions: Array<{ id: string } & Session>;
}

function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!out.has(name)) out.set(name, part.slice(eq + 1).trim());
  }
  return out;
}

export interface AuthOptions {
  dataDir: string;
  /** Null: no login. */
  password: string | null;
  /** For tests. */
  now?: () => number;
}

export interface AuthState {
  enabled: boolean;
}

export async function registerAuth(app: FastifyInstance, opts: AuthOptions): Promise<AuthState> {
  const now = opts.now ?? Date.now;
  if (opts.password === null) {
    app.get('/api/auth', async () => ({ enabled: false, loggedIn: true }));
    app.post('/api/auth/login', async (_req, reply) => reply.code(404).send({ error: 'auth-off', message: 'This server has no login' }));
    app.post('/api/auth/logout', async (_req, reply) => reply.code(204).send());
    return { enabled: false };
  }
  const password = opts.password;
  const file = path.join(opts.dataDir, SESSIONS_FILE);

  // Checking logins: a key from a salt that lives only as long as this process.
  const loginSalt = randomBytes(16);
  const expected = await scrypt(password, loginSalt);

  // Sessions from before a restart stay valid only if the password is the same.
  const sessions = new Map<string, Session>();
  let stored: Pick<SessionsFile, 'salt' | 'check'> | null = null;
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<SessionsFile>;
    if (data.version === 1 && typeof data.salt === 'string' && typeof data.check === 'string' && Array.isArray(data.sessions)) {
      const key = await scrypt(password, Buffer.from(data.salt, 'base64'));
      const check = Buffer.from(data.check, 'base64');
      if (check.length === key.length && timingSafeEqual(check, key)) {
        stored = { salt: data.salt, check: data.check };
        for (const s of data.sessions) {
          if (s && typeof s.id === 'string' && /^[0-9a-f]{64}$/.test(s.id) && Number.isFinite(s.created) && Number.isFinite(s.expires) && s.expires > now()) {
            sessions.set(s.id, { created: s.created, expires: s.expires });
          }
        }
      }
    }
  } catch {
    // No file yet, or unreadable: start without sessions.
  }
  if (!stored) {
    const salt = randomBytes(16);
    stored = { salt: salt.toString('base64'), check: (await scrypt(password, salt)).toString('base64') };
  }
  const header = stored;

  let saving = Promise.resolve();
  const save = () => {
    const data: SessionsFile = { version: 1, ...header, sessions: [...sessions].map(([id, s]) => ({ id, ...s })) };
    saving = saving.then(() => writeFileAtomic(file, JSON.stringify(data))).catch((e: unknown) => app.log.error(e, 'saving sessions failed'));
    return saving;
  };
  await save();

  const sessionId = (req: FastifyRequest): string | null => {
    const token = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
    if (!token || !TOKEN_RE.test(token)) return null;
    const id = sha256(token);
    const s = sessions.get(id);
    if (!s) return null;
    if (s.expires <= now()) {
      sessions.delete(id);
      void save();
      return null;
    }
    return id;
  };

  const cookie = (req: FastifyRequest, value: string, maxAge: number) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${req.protocol === 'https' ? '; Secure' : ''}`;

  // Failed logins: per client address and in total, over a sliding window.
  const fails = new Map<string, number[]>();
  let allFails: number[] = [];
  const recent = (list: number[], t: number) => list.filter((x) => x > t - FAIL_WINDOW_MS);
  /** Seconds to wait before the next try, or 0. */
  const waitFor = (ip: string, t: number): number => {
    allFails = recent(allFails, t);
    for (const [k, v] of fails) {
      const r = recent(v, t);
      if (r.length) fails.set(k, r);
      else fails.delete(k);
    }
    const mine = fails.get(ip) ?? [];
    const until = (list: number[], max: number) => (list.length >= max ? list[list.length - max]! + FAIL_WINDOW_MS : 0);
    const end = Math.max(until(mine, FAILS_PER_CLIENT), until(allFails, FAILS_TOTAL));
    return end > t ? Math.ceil((end - t) / 1000) : 0;
  };

  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url;
    if (!route || !route.startsWith('/api/') || PUBLIC_ROUTES.has(route)) return;
    if (sessionId(req)) return;
    return reply.code(401).send({ error: 'auth-required', message: 'Log in first' });
  });

  app.get('/api/auth', async (req) => ({ enabled: true, loggedIn: sessionId(req) !== null }));

  app.post('/api/auth/login', { bodyLimit: 8 * 1024 }, async (req, reply) => {
    const t = now();
    const wait = waitFor(req.ip, t);
    if (wait > 0) return reply.code(429).header('Retry-After', String(wait)).send({ error: 'auth-throttled', params: { seconds: wait }, message: 'Too many failed logins' });
    const given = (req.body as { password?: unknown } | null)?.password;
    const ok =
      typeof given === 'string' && given.length <= MAX_PASSWORD_LENGTH && timingSafeEqual(await scrypt(given, loginSalt), expected);
    if (!ok) {
      if (fails.size > 10_000) fails.clear();
      fails.set(req.ip, [...(fails.get(req.ip) ?? []), t]);
      allFails.push(t);
      return reply.code(401).send({ error: 'auth-failed', message: 'Wrong password' });
    }
    fails.delete(req.ip);
    // A fresh token for every login; the old one of this browser (if any) ends.
    const old = sessionId(req);
    if (old) sessions.delete(old);
    const token = randomBytes(32).toString('base64url');
    sessions.set(sha256(token), { created: t, expires: t + SESSION_DAYS * 86_400_000 });
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    await save();
    return reply.code(204).header('Set-Cookie', cookie(req, token, SESSION_DAYS * 86_400)).header('Cache-Control', 'no-store').send();
  });

  const logout = async (req: FastifyRequest, reply: FastifyReply, everywhere: boolean) => {
    const id = sessionId(req);
    // Public route: write only when a session actually ended.
    if (everywhere || id) {
      if (everywhere) sessions.clear();
      else sessions.delete(id!);
      await save();
    }
    return reply.code(204).header('Set-Cookie', cookie(req, '', 0)).send();
  };
  app.post('/api/auth/logout', async (req, reply) => logout(req, reply, false));
  // Not public: only a logged-in device can end every session.
  app.post('/api/auth/logout-all', async (req, reply) => logout(req, reply, true));

  return { enabled: true };
}
