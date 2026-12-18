// SPDX-License-Identifier: AGPL-3.0-only
// Printer connections against small simulated OctoPrint and Moonraker servers (no real printer).
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import { buildProgram, exportGcode, sidewinderX1Template, type PlotPath, type PrinterProfile } from '@inkplot/core';
import { buildApp } from '../src/app.js';
import { normalizeLinkUrl, parsePrinterHosts, uploadName } from '../src/links.js';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
interface Fake {
  host: string;
  seen: Seen[];
  close(): Promise<void>;
}
type Answer = { status: number; json?: unknown; headers?: Record<string, string> };

async function fakeServer(handle: (r: Seen) => Answer): Promise<Fake> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const r = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(r);
      const a = handle(r);
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...a.headers });
      res.end(a.json === undefined ? '' : JSON.stringify(a.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { host: `127.0.0.1:${port}`, seen, close: () => new Promise((r) => server.close(() => r())) };
}

/** Multipart field values and the uploaded file's name. */
function multipart(body: string): { fields: Record<string, string>; filename?: string; file?: string } {
  const fields: Record<string, string> = {};
  let filename: string | undefined;
  let file: string | undefined;
  for (const part of body.split(/\r\n--[^\r\n]+/)) {
    const m = /name="([^"]+)"(?:; filename="([^"]+)")?[\s\S]*?\r\n\r\n([\s\S]*)$/.exec(part);
    if (!m) continue;
    if (m[2]) {
      filename = m[2];
      file = m[3];
    } else fields[m[1]!] = m[3]!;
  }
  return { fields, filename, file };
}

function fakeOctoPrint(key: string) {
  const state = { job: 'Operational', file: null as string | null, completion: null as number | null, filepos: null as number | null };
  const handle = (r: Seen): Answer => {
    if (r.headers['x-api-key'] !== key) return { status: 403, json: { error: 'Forbidden' } };
    const u = new URL(r.url, 'http://x');
    if (r.method === 'GET' && u.pathname === '/api/version') return { status: 200, json: { api: '0.1', server: '1.10.2', text: 'OctoPrint 1.10.2' } };
    if (r.method === 'GET' && u.pathname === '/api/job')
      return { status: 200, json: { state: state.job, job: { file: { name: state.file, path: state.file, size: 1000 } }, progress: { completion: state.completion, filepos: state.filepos } } };
    if (r.method === 'POST' && u.pathname === '/api/files/local') {
      const { filename } = multipart(r.body);
      return { status: 201, json: { done: true, files: { local: { name: filename, path: filename, origin: 'local' } } } };
    }
    if (r.method === 'POST' && u.pathname.startsWith('/api/files/local/')) {
      const b = JSON.parse(r.body) as { command: string; print?: boolean };
      if (state.job !== 'Operational') return { status: 409, json: { error: 'Printer is busy' } };
      if (b.command === 'select' && b.print) {
        state.job = 'Printing';
        state.file = decodeURIComponent(u.pathname.slice('/api/files/local/'.length));
        state.completion = 45;
        state.filepos = 1234;
      }
      return { status: 204 };
    }
    if (r.method === 'POST' && u.pathname === '/api/job') {
      const b = JSON.parse(r.body) as { command: string; action?: string };
      if (b.command === 'pause') {
        if (state.job !== 'Printing' && state.job !== 'Paused') return { status: 409, json: { error: 'Printer is not printing' } };
        state.job = b.action === 'resume' ? 'Printing' : 'Paused';
      }
      if (b.command === 'cancel') state.job = 'Operational';
      return { status: 204 };
    }
    return { status: 404, json: { error: 'Not found' } };
  };
  return { state, handle };
}

function fakeMoonraker(key: string) {
  const state = { print: 'standby', filename: '' };
  const handle = (r: Seen): Answer => {
    if (r.headers['x-api-key'] !== key) return { status: 401, json: { error: { code: 401, message: 'Unauthorized' } } };
    const u = new URL(r.url, 'http://x');
    if (r.method === 'GET' && u.pathname === '/server/info') return { status: 200, json: { result: { klippy_connected: true, klippy_state: 'ready', moonraker_version: 'v0.9.3' } } };
    if (r.method === 'GET' && u.pathname === '/printer/objects/query')
      return {
        status: 200,
        json: { result: { eventtime: 1, status: { print_stats: { state: state.print, filename: state.filename, message: '' }, virtual_sdcard: { progress: 0.25, file_position: 4321, is_active: true } } } },
      };
    if (r.method === 'POST' && u.pathname === '/server/files/upload') {
      const { fields, filename } = multipart(r.body);
      // As in Moonraker's file manager documentation: not wrapped in {result}.
      return { status: 201, json: { item: { path: `${fields.path}/${filename}`, root: fields.root }, print_started: false, action: 'create_file' } };
    }
    if (r.method === 'POST' && u.pathname === '/printer/print/start') {
      state.print = 'printing';
      state.filename = u.searchParams.get('filename') ?? '';
      return { status: 200, json: { result: 'ok' } };
    }
    if (r.method === 'POST' && u.pathname === '/printer/print/pause') state.print = 'paused';
    else if (r.method === 'POST' && u.pathname === '/printer/print/resume') state.print = 'printing';
    else if (r.method === 'POST' && u.pathname === '/printer/print/cancel') state.print = 'cancelled';
    else return { status: 404, json: { error: { code: 404, message: 'Not Found' } } };
    return { status: 200, json: { result: 'ok' } };
  };
  return { state, handle };
}

function calibrated(): PrinterProfile {
  const p = sidewinderX1Template();
  p.pen = { offsetX: 30, offsetY: 5, zDown: 1.2, zUp: 3 };
  p.paper = { originX: 40, originY: 280, xDir: 1, yDir: -1, swapAxes: false };
  p.limits = { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0.5, zMax: 50 };
  for (const s of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const) p.calibration[s] = { done: true };
  return p;
}

const stroke: PlotPath = { points: [[20, 20], [60, 30]], penId: 'p', sourceId: 's', preserveDirection: true, orderGroup: 's', role: 'ink' };
const gcodeFor = (p: PrinterProfile) => exportGcode(buildProgram([stroke], [{ id: 'p', name: 'Black', color: '#000000', width: 0.4 }], p), p, { page: { width: 148, height: 105 } });

let dir: string;
let app: FastifyInstance;
const fakes: Fake[] = [];

async function start(hosts: string[]) {
  app = await buildApp({ dataDir: dir, printerHosts: hosts });
}
async function addPrinter(p = calibrated()) {
  expect((await app.inject({ method: 'PUT', url: `/api/printers/${p.id}`, payload: p })).statusCode).toBe(200);
  return p;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkplot-links-'));
});
afterEach(async () => {
  await app?.close();
  for (const f of fakes.splice(0)) await f.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('printer connection settings', () => {
  it('parses the host list and addresses strictly', () => {
    expect(parsePrinterHosts(undefined)).toEqual([]);
    expect(parsePrinterHosts(' OctoPi.local, 192.168.1.20:7125 ')).toEqual(['octopi.local', '192.168.1.20:7125']);
    expect(() => parsePrinterHosts('http://octopi.local')).toThrow(/host or host:port/);
    expect(() => parsePrinterHosts('octopi.local/path')).toThrow();
    const hosts = ['octopi.local', '192.168.1.20:7125'];
    expect(normalizeLinkUrl('http://OctoPi.local', hosts)).toBe('http://octopi.local/');
    expect(normalizeLinkUrl('https://octopi.local/octoprint', hosts)).toBe('https://octopi.local/octoprint/');
    expect(() => normalizeLinkUrl('http://192.168.1.20', hosts)).toThrow(/link-host/);
    expect(() => normalizeLinkUrl('http://user:pw@octopi.local/', hosts)).toThrow(/link-url/);
    expect(() => normalizeLinkUrl('file:///etc/passwd', hosts)).toThrow(/link-url/);
    expect(() => normalizeLinkUrl('http://octopi.local/?x=1', hosts)).toThrow(/link-url/);
    expect(uploadName('Brief an Max – Seite 1')).toBe('inkplot-Brief-an-Max-Seite-1.gcode');
    expect(uploadName('はがき')).toBe('inkplot-plot.gcode');
    expect(uploadName('../../etc/x.gcode')).toBe('inkplot-etc-x.gcode');
  });

  it('is off unless the operator lists printer hosts', async () => {
    await start([]);
    const p = await addPrinter();
    expect((await app.inject('/api/links')).json()).toEqual({ enabled: false, hosts: [], links: {} });
    const put = await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: 'http://octopi.local/' } });
    expect(put.statusCode).toBe(403);
    expect(put.json().error).toBe('link-disabled');
    expect((await app.inject({ method: 'POST', url: `/api/links/${p.id}/start`, payload: {} })).json().error).toBe('link-disabled');
  });

  it('accepts listed hosts only and keeps API keys on the server', async () => {
    await start(['octopi.local']);
    const p = await addPrinter();
    const bad = await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: 'http://evil.example/' } });
    expect(bad.json()).toMatchObject({ error: 'link-host', params: { host: 'evil.example', hosts: 'octopi.local' } });
    expect((await app.inject({ method: 'PUT', url: '/api/links/printer_nope', payload: { kind: 'octoprint', url: 'http://octopi.local/' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'telnet', url: 'http://octopi.local/' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: 'http://octopi.local/', apiKey: 'has space' } })).statusCode).toBe(400);

    const saved = await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: 'http://octopi.local', apiKey: 'SECRET123' } });
    expect(saved.json()).toEqual({ kind: 'octoprint', url: 'http://octopi.local/', hasKey: true });
    const list = await app.inject('/api/links');
    expect(list.json()).toEqual({ enabled: true, hosts: ['octopi.local'], links: { [p.id]: { kind: 'octoprint', url: 'http://octopi.local/', hasKey: true } } });
    expect(list.body).not.toContain('SECRET123');
    const file = path.join(dir, 'printer-links.json');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const backup = unzipSync(new Uint8Array((await app.inject('/api/backup')).rawPayload));
    expect(Object.keys(backup).some((n) => n.includes('links'))).toBe(false);
    expect(Object.values(backup).some((d) => Buffer.from(d).toString('utf8').includes('SECRET123'))).toBe(false);

    // Leaving the key out keeps it; null removes it.
    await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'moonraker', url: 'http://octopi.local:80/' } });
    expect(fs.readFileSync(file, 'utf8')).toContain('SECRET123');
    expect((await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'moonraker', url: 'http://octopi.local/', apiKey: null } })).json().hasKey).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('SECRET123');
    // An id that names Object.prototype stays an ordinary key.
    const proto = { ...calibrated(), id: '__proto__' };
    expect((await app.inject({ method: 'PUT', url: '/api/printers/__proto__', payload: proto })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/links/__proto__', payload: { kind: 'octoprint', url: 'http://octopi.local/' } })).statusCode).toBe(200);
    expect(Object.keys((await app.inject('/api/links')).json().links).sort()).toEqual(['__proto__', p.id].sort());
    expect(({} as Record<string, unknown>).kind).toBeUndefined();
    await app.inject({ method: 'DELETE', url: '/api/links/__proto__' });
    expect((await app.inject({ method: 'DELETE', url: `/api/links/${p.id}` })).statusCode).toBe(200);
    expect((await app.inject('/api/links')).json().links).toEqual({});
  });
});

describe('OctoPrint', () => {
  it('uploads only checked G-code and starts only that file, once', async () => {
    const octo = fakeOctoPrint('KEY');
    const fake = await fakeServer(octo.handle);
    fakes.push(fake);
    await start([fake.host]);
    const p = await addPrinter();
    await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: `http://${fake.host}/`, apiKey: 'KEY' } });
    const base = `/api/links/${p.id}`;

    expect((await app.inject({ method: 'POST', url: `${base}/test` })).json()).toEqual({ software: 'OctoPrint 1.10.2', ready: true });

    // Dangerous or out-of-range G-code never reaches the printer.
    const rejected = await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'x', gcode: 'M104 S200\nG90\nG1 X10 Y10 F3000' } });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toMatchObject({ error: 'gcode-rejected', issues: [{ code: 'dangerous', line: 1, detail: 'heating' }] });
    expect((await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'x', gcode: 'G90\nG1 X400 Y10 F3000' } })).json().issues[0].code).toBe('bounds');
    expect(fake.seen.some((r) => r.url.startsWith('/api/files'))).toBe(false);

    const up = await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'Brief an Max', gcode: gcodeFor(p) } });
    expect(up.json()).toMatchObject({ file: 'inkplot-Brief-an-Max.gcode', drawing: true });
    const sent = fake.seen.find((r) => r.url === '/api/files/local')!;
    expect(sent.headers['x-api-key']).toBe('KEY');
    const form = multipart(sent.body);
    expect(form.fields).toMatchObject({ select: 'false', print: 'false' });
    expect(form.file).toContain('; stroke 1/1');
    expect(octo.state.job).toBe('Operational');

    expect((await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: 'other.gcode' } })).json().error).toBe('upload-unknown');
    // Printer settings changed after the upload, even without a new updatedAt: upload again.
    await addPrinter({ ...p, limits: { ...p.limits, xMax: 250 } });
    expect((await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: 'inkplot-Brief-an-Max.gcode' } })).json().error).toBe('printer-changed');
    await addPrinter(p);
    const again = (await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'Brief an Max', gcode: gcodeFor(p) } })).json();
    expect((await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: again.file } })).json()).toEqual({ ok: true, file: 'inkplot-Brief-an-Max.gcode' });
    expect(JSON.parse(fake.seen.at(-1)!.body)).toEqual({ command: 'select', print: true });
    expect((await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: again.file } })).json().error).toBe('upload-unknown');

    expect((await app.inject(`${base}/status`)).json()).toEqual({ state: 'printing', file: 'inkplot-Brief-an-Max.gcode', progress: 0.45, filePosition: 1234, uploaded: null });
    expect((await app.inject({ method: 'POST', url: `${base}/pause` })).statusCode).toBe(200);
    expect(octo.state.job).toBe('Paused');
    expect((await app.inject({ method: 'POST', url: `${base}/resume` })).statusCode).toBe(200);
    expect(octo.state.job).toBe('Printing');
    expect((await app.inject({ method: 'POST', url: `${base}/cancel` })).statusCode).toBe(200);
    expect(octo.state.job).toBe('Operational');
    // The printer's own refusal comes through as "busy".
    const notPrinting = await app.inject({ method: 'POST', url: `${base}/pause` });
    expect(notPrinting.statusCode).toBe(409);
    expect(notPrinting.json()).toMatchObject({ error: 'link-busy', params: { detail: 'Printer is not printing' } });
  });

  it('reports wrong keys, unreachable printers and redirects without following them', async () => {
    const fake = await fakeServer(fakeOctoPrint('KEY').handle);
    const redirect = await fakeServer(() => ({ status: 302, headers: { Location: 'http://evil.example/' } }));
    const gone = await fakeServer(() => ({ status: 200 }));
    fakes.push(fake, redirect);
    await gone.close();
    await start([fake.host, redirect.host, gone.host]);
    const p = await addPrinter();
    const test = async (host: string, apiKey: string) => {
      await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: `http://${host}/`, apiKey } });
      return (await app.inject({ method: 'POST', url: `/api/links/${p.id}/test` })).json();
    };
    expect(await test(fake.host, 'WRONG')).toMatchObject({ error: 'link-auth', params: { status: 403 } });
    expect(await test(redirect.host, 'KEY')).toMatchObject({ error: 'link-redirect' });
    expect(redirect.seen).toHaveLength(1);
    expect(await test(gone.host, 'KEY')).toMatchObject({ error: 'link-unreachable', params: { host: gone.host } });
  });
});

describe('Moonraker', () => {
  it('uploads into gcodes/inkplot and controls the print', async () => {
    const moon = fakeMoonraker('MKEY');
    const fake = await fakeServer(moon.handle);
    fakes.push(fake);
    await start([fake.host]);
    const p = await addPrinter();
    await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'moonraker', url: `http://${fake.host}`, apiKey: 'MKEY' } });
    const base = `/api/links/${p.id}`;
    expect((await app.inject({ method: 'POST', url: `${base}/test` })).json()).toEqual({ software: 'Moonraker v0.9.3', ready: true });
    const up = (await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'Karte', gcode: gcodeFor(p) } })).json();
    expect(up.file).toBe('inkplot/inkplot-Karte.gcode');
    expect(multipart(fake.seen.find((r) => r.url === '/server/files/upload')!.body).fields).toEqual({ root: 'gcodes', path: 'inkplot' });
    expect(moon.state.print).toBe('standby');
    await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: up.file } });
    expect(fake.seen.at(-1)!.url).toBe('/printer/print/start?filename=inkplot%2Finkplot-Karte.gcode');
    expect((await app.inject(`${base}/status`)).json()).toEqual({ state: 'printing', file: 'inkplot/inkplot-Karte.gcode', progress: 0.25, filePosition: 4321, uploaded: null });
    for (const [action, state] of [
      ['pause', 'paused'],
      ['resume', 'printing'],
      ['cancel', 'cancelled'],
    ] as const) {
      expect((await app.inject({ method: 'POST', url: `${base}/${action}` })).json()).toEqual({ ok: true });
      expect(moon.state.print).toBe(state);
    }
    expect((await app.inject(`${base}/status`)).json().state).toBe('cancelled');
  });
});
