// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, type AppConfig } from '../src/app.js';
import { FAIL_WINDOW_MS, FAILS_PER_CLIENT, parseTrustProxy, readPassword, SESSION_COOKIE } from '../src/auth.js';

const PASSWORD = 'correct horse battery staple';
let dir: string;
const apps: FastifyInstance[] = [];
let clock = 1_800_000_000_000;

async function start(config: Partial<AppConfig> = {}): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir: dir, password: PASSWORD, now: () => clock, ...config });
  apps.push(app);
  return app;
}

const login = (app: FastifyInstance, password = PASSWORD, ip = '127.0.0.1', headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { password }, remoteAddress: ip, headers });

/** The session cookie a login set, as a Cookie header value. */
function cookieOf(res: { headers: Record<string, unknown> }): string {
  const set = String(res.headers['set-cookie']);
  const m = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(set);
  if (!m) throw new Error(`no session cookie in ${set}`);
  return `${SESSION_COOKIE}=${m[1]}`;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkplot-auth-'));
});
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('login', () => {
  it('is off without a password', async () => {
    const app = await start({ password: null });
    expect((await app.inject('/api/auth')).json()).toEqual({ enabled: false, loggedIn: true });
    expect((await app.inject('/api/documents')).statusCode).toBe(200);
    expect((await login(app)).json().error).toBe('auth-off');
    expect(fs.existsSync(path.join(dir, 'auth-sessions.json'))).toBe(false);
  });

  it('protects every API route but health and the login itself', async () => {
    const app = await start();
    expect((await app.inject('/api/auth')).json()).toEqual({ enabled: true, loggedIn: false });
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    for (const url of ['/api/documents', '/api/settings', '/api/backup', '/api/printers', '/api/links', '/%61pi/documents', '/api/documents/doc_x']) {
      const r = await app.inject(url);
      expect(r.statusCode, url).toBe(401);
      expect(r.json().error).toBe('auth-required');
    }
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'en', defaultPrinterId: null } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from('x') })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout-all' })).statusCode).toBe(401);
  });

  it('logs in with a session cookie and out again', async () => {
    const app = await start();
    const wrong = await login(app, 'not the password');
    expect([wrong.statusCode, wrong.json().error]).toEqual([401, 'auth-failed']);
    expect(wrong.headers['set-cookie']).toBeUndefined();

    const ok = await login(app);
    expect(ok.statusCode).toBe(204);
    const set = String(ok.headers['set-cookie']);
    expect(set).toMatch(/; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    expect(set).not.toContain('Secure');
    const cookie = cookieOf(ok);
    expect((await app.inject({ url: '/api/auth', headers: { cookie } })).json()).toEqual({ enabled: true, loggedIn: true });
    expect((await app.inject({ url: '/api/documents', headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/documents', headers: { cookie: `other=1; ${cookie}` } })).statusCode).toBe(200);

    // The server keeps only hashes of the tokens, readable by its own user only.
    const file = path.join(dir, 'auth-sessions.json');
    const stored = fs.readFileSync(file, 'utf8');
    expect(stored).not.toContain(cookie.split('=')[1]);
    expect(stored).not.toContain(PASSWORD);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    // Not part of backups.
    const zip = (await app.inject({ url: '/api/backup', headers: { cookie } })).rawPayload;
    expect(zip.includes(Buffer.from('auth-sessions'))).toBe(false);

    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers['set-cookie'])).toMatch(new RegExp(`^${SESSION_COOKIE}=; .*Max-Age=0`));
    expect((await app.inject({ url: '/api/documents', headers: { cookie } })).statusCode).toBe(401);
  });

  it('marks the cookie Secure behind a trusted HTTPS proxy only', async () => {
    const proto = { 'x-forwarded-proto': 'https' };
    const untrusted = await start();
    expect(String((await login(untrusted, PASSWORD, '10.0.0.5', proto)).headers['set-cookie'])).not.toContain('Secure');
    const trusted = await start({ trustProxy: ['10.0.0.5'] });
    expect(String((await login(trusted, PASSWORD, '10.0.0.5', proto)).headers['set-cookie'])).toMatch(/; Secure$/);
  });

  it('ends sessions after 30 days, everywhere, or when the password changes', async () => {
    let app = await start();
    const a = cookieOf(await login(app));
    const b = cookieOf(await login(app));
    // Sessions survive a restart with the same password.
    await app.close();
    app = await start();
    expect((await app.inject({ url: '/api/documents', headers: { cookie: a } })).statusCode).toBe(200);
    // Log out everywhere ends the other device's session too.
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout-all', headers: { cookie: a } })).statusCode).toBe(204);
    expect((await app.inject({ url: '/api/documents', headers: { cookie: b } })).statusCode).toBe(401);

    const c = cookieOf(await login(app));
    clock += 30 * 86_400_000 + 1;
    expect((await app.inject({ url: '/api/documents', headers: { cookie: c } })).statusCode).toBe(401);

    const d = cookieOf(await login(app));
    await app.close();
    app = await start({ password: 'a different password' });
    expect((await app.inject({ url: '/api/documents', headers: { cookie: d } })).statusCode).toBe(401);
  });

  it('slows down guessing per client and in total', async () => {
    const app = await start();
    for (let i = 0; i < FAILS_PER_CLIENT; i++) expect((await login(app, `guess ${i}`, '192.0.2.1')).statusCode).toBe(401);
    // Even the right password waits now, from that address.
    const blocked = await login(app, PASSWORD, '192.0.2.1');
    expect([blocked.statusCode, blocked.json().error]).toEqual([429, 'auth-throttled']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json().params.seconds).toBe(Number(blocked.headers['retry-after']));
    // Another address is not affected.
    expect((await login(app, PASSWORD, '192.0.2.2')).statusCode).toBe(204);
    clock += FAIL_WINDOW_MS + 1;
    expect((await login(app, PASSWORD, '192.0.2.1')).statusCode).toBe(204);

    // Without a trusted proxy, X-Forwarded-For does not give a fresh address for every guess.
    for (let i = 0; i < FAILS_PER_CLIENT; i++) await login(app, `guess ${i}`, '192.0.2.3', { 'x-forwarded-for': `198.51.100.${i}` });
    expect((await login(app, PASSWORD, '192.0.2.3', { 'x-forwarded-for': '198.51.100.99' })).statusCode).toBe(429);

    // In total: many addresses together are limited too.
    clock += FAIL_WINDOW_MS + 1;
    for (let i = 0; i < 100; i++) await login(app, 'guess', `203.0.113.${i}`);
    expect((await login(app, PASSWORD, '203.0.113.200')).statusCode).toBe(429);
  }, 120_000); // over a hundred logins at the real scrypt cost

  it('refuses oversized or malformed logins', async () => {
    const app = await start();
    expect((await login(app, 'x'.repeat(2000))).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'x'.repeat(20_000) } })).statusCode).toBe(413);
    expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 42 } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/documents', headers: { cookie: `${SESSION_COOKIE}=../../etc/passwd` } })).statusCode).toBe(401);
  });
});

describe('configuration', () => {
  it('reads the password from the environment or a file', async () => {
    expect(await readPassword({})).toBeNull();
    expect(await readPassword({ INKPLOT_PASSWORD: '' })).toBeNull();
    expect(await readPassword({ INKPLOT_PASSWORD: PASSWORD })).toBe(PASSWORD);
    await expect(readPassword({ INKPLOT_PASSWORD: 'short' })).rejects.toThrow(/at least 8/);
    const file = path.join(dir, 'secret');
    fs.writeFileSync(file, `${PASSWORD}\n`);
    expect(await readPassword({ INKPLOT_PASSWORD_FILE: file })).toBe(PASSWORD);
    await expect(readPassword({ INKPLOT_PASSWORD_FILE: file, INKPLOT_PASSWORD: PASSWORD })).rejects.toThrow(/not both/);
    await expect(readPassword({ INKPLOT_PASSWORD_FILE: path.join(dir, 'missing') })).rejects.toThrow(/cannot read/);
  });

  it('trusts only the proxies it is told about', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('loopback, 172.18.0.0/16, fd00::1')).toEqual(['loopback', '172.18.0.0/16', 'fd00::1']);
    expect(() => parseTrustProxy('proxy.example')).toThrow(/INKPLOT_TRUST_PROXY/);
  });
});
