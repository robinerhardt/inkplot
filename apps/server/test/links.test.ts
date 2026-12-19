// SPDX-License-Identifier: AGPL-3.0-only
// Printer connections against small simulated OctoPrint and Moonraker servers (no real printer).
import { WebSocketServer } from 'ws';
import { cameraUrl, frames } from '../src/camera.js';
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
  server: http.Server;
  host: string;
  seen: Seen[];
  close(): Promise<void>;
}
type Answer = { raw?: string; status: number; json?: unknown; headers?: Record<string, string> };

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
      res.end(a.raw ?? (a.json === undefined ? '' : JSON.stringify(a.json)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, host: `127.0.0.1:${port}`, seen, close: () => new Promise((r) => server.close(() => r())) };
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
      return {
        status: 200,
        json: { state: state.job, job: { file: { name: state.file, path: state.file, size: 1000 } }, progress: { completion: state.completion, filepos: state.filepos } },
      };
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
  const state = { print: 'standby', filename: '', data: '', temperature: 22, target: 0, homed: 'xyz', config: {} as Record<string, unknown>, failStart: false };
  const handle = (r: Seen): Answer => {
    if (r.headers['x-api-key'] !== key) return { status: 401, json: { error: { code: 401, message: 'Unauthorized' } } };
    const u = new URL(r.url, 'http://x');
    if (r.method === 'GET' && u.pathname === '/server/info')
      return { status: 200, json: { result: { klippy_connected: true, klippy_state: 'ready', moonraker_version: 'v0.9.3' } } };
    if (r.method === 'GET' && u.pathname.startsWith('/server/files/gcodes/')) return { status: 200, raw: state.data };
    if (r.method === 'POST' && u.pathname === '/printer/gcode/script') return { status: 200, json: { result: 'ok' } };
    if (r.method === 'GET' && u.pathname === '/printer/objects/query')
      return {
        status: 200,
        json: {
          result: {
            status: {
              webhooks: { state: 'ready' },
              configfile: { config: { printer: { kinematics: 'cartesian' }, pause_resume: {}, virtual_sdcard: {}, ...state.config } },
              idle_timeout: { state: 'Ready' },
              pause_resume: { is_paused: state.print === 'paused' },
              toolhead: { position: [10, 20, 5], homed_axes: state.homed, axis_minimum: [0, 0, 0], axis_maximum: [320, 330, 100] },
              gcode_move: { homing_origin: [0, 0, 0], speed_factor: 1, gcode_position: [10, 20, 5] },
              heaters: { available_heaters: ['extruder'] },
              extruder: { temperature: state.temperature, target: state.target },
              print_stats: { state: state.print, filename: state.filename, message: '' },
              virtual_sdcard: { progress: 0.25, file_position: 4321, is_active: state.print === 'printing' },
            },
          },
        },
      };
    if (r.method === 'POST' && u.pathname === '/server/files/upload') {
      const { fields, filename } = multipart(r.body);
      state.data = multipart(r.body).file!;
      // As in Moonraker's file manager documentation: not wrapped in {result}.
      return { status: 201, json: { item: { path: `${fields.path}/${filename}`, root: fields.root }, print_started: false, action: 'create_file' } };
    }
    if (r.method === 'POST' && u.pathname === '/printer/print/start') {
      if (state.failStart) return { status: 200, json: { error: 'unknown' } };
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

const stroke: PlotPath = {
  points: [
    [20, 20],
    [60, 30],
  ],
  penId: 'p',
  sourceId: 's',
  preserveDirection: true,
  orderGroup: 's',
  role: 'ink',
};
const gcodeFor = (p: PrinterProfile) =>
  exportGcode(buildProgram([stroke], [{ id: 'p', name: 'Black', color: '#000000', width: 0.4 }], p), p, { page: { width: 148, height: 105 } });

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

  it('disables just one profile, preserves the key and rechecks the allowlist on reactivation', async () => {
    await start(['sim.invalid']);
    const first = await addPrinter();
    const second = await addPrinter({ ...calibrated(), id: 'printer_second' });
    const url = '/api/links/' + first.id;
    const link = { kind: 'moonraker', url: 'http://sim.invalid/' };
    const put = (payload: object) => app.inject({ method: 'PUT', url, payload: { ...link, ...payload } });
    await put({ apiKey: 'example' });
    await app.inject({ method: 'PUT', url: '/api/links/' + second.id, payload: link });
    expect((await put({ disabled: 'false' })).statusCode).toBe(400);
    expect((await put({ disabled: true })).json()).toEqual({ ...link, disabled: true, hasKey: true });
    expect((await put({})).json().disabled).toBe(true);
    expect((await app.inject(url + '/live')).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: url + '/test' })).statusCode).toBe(403);
    expect((await app.inject('/api/links')).json().links[second.id].disabled).toBeUndefined();
    expect((await put({ disabled: false, url: 'http://other.invalid/' })).statusCode).toBe(400);
    expect((await put({ disabled: false })).json()).toEqual({ ...link, hasKey: true });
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
    await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'octoprint', url: 'http://octopi.local:80/' } });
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
    // No controls are sent after the owned job is over.
    const notPrinting = await app.inject({ method: 'POST', url: `${base}/pause` });
    expect(notPrinting.statusCode).toBe(409);
    expect(notPrinting.json().error).toBe('moon-job');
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
    const p = await addPrinter({ ...calibrated(), firmware: 'klipper' });
    await app.inject({ method: 'PUT', url: `/api/links/${p.id}`, payload: { kind: 'moonraker', url: `http://${fake.host}`, apiKey: 'MKEY' } });
    const base = `/api/links/${p.id}`;
    expect((await app.inject({ method: 'POST', url: `${base}/test` })).json()).toEqual({ software: 'Moonraker v0.9.3', ready: true });
    const up = (await app.inject({ method: 'POST', url: `${base}/upload`, payload: { name: 'Karte', gcode: gcodeFor(p) } })).json();
    expect(up.file).toMatch(/^inkplot\/inkplot-Karte-[a-f0-9-]+\.gcode$/);
    expect(multipart(fake.seen.find((r) => r.url === '/server/files/upload')!.body).fields).toEqual({ root: 'gcodes', path: 'inkplot' });
    expect(moon.state.print).toBe('standby');
    await app.inject({ method: 'POST', url: `${base}/start`, payload: { file: up.file, confirmed: true } });
    expect(fake.seen.at(-1)!.url).toBe('/printer/print/start?filename=' + encodeURIComponent(up.file));
    expect((await app.inject(`${base}/status`)).json()).toEqual({ state: 'printing', file: up.file, progress: 0.25, filePosition: 4321, uploaded: null });
    for (const [action, state] of [
      ['pause', 'paused'],
      ['resume', 'printing'],
      ['cancel', 'cancelled'],
    ] as const) {
      expect((await app.inject({ method: 'POST', url: `${base}/${action}`, payload: { confirmed: true } })).json()).toEqual({ ok: true });
      expect(moon.state.print).toBe(state);
    }
    expect((await app.inject(`${base}/status`)).json().state).toBe('cancelled');
  });
  it('refuses unsafe actions, changed files, unrelated jobs and uncertain repeat starts', async () => {
    const moon = fakeMoonraker('MKEY');
    const fake = await fakeServer(moon.handle);
    fakes.push(fake);
    await start([fake.host]);
    const p = await addPrinter({ ...calibrated(), firmware: 'klipper', allowHoming: true });
    const base = '/api/links/' + p.id;
    await app.inject({ method: 'PUT', url: base, payload: { kind: 'moonraker', url: 'http://' + fake.host, apiKey: 'MKEY' } });
    const post = async (action: string, payload: Record<string, unknown> = {}) => (await app.inject({ method: 'POST', url: base + '/' + action, payload })).json();
    const gcode = gcodeFor(p);
    expect(gcode).toContain('TURN_OFF_HEATERS\nG21\nG90');
    expect(gcode).not.toMatch(/M84|G28|START_PRINT|END_PRINT/);
    for (const line of ['G28', 'START_PRINT', 'M104 S1', 'END_PRINT', 'G1 X1 Y2 E2 F60', 'G1 Z0.6 F60', 'G1 Z1 F60 (PAUSE)', 'PAUSE', 'G91', 'SET_GCODE_OFFSET Z=2']) {
      expect((await post('upload', { gcode: gcode.replace('G90', 'G90\n' + line) })).error).toBe('gcode-rejected');
    }
    moon.state.config = { 'gcode_macro pause': { rename_existing: 'PAUSE_BASE' } };
    expect((await post('upload', { gcode: gcode + 'PAUSE\nM400\n' })).error).toBe('moon-macros');
    moon.state.config = {};
    const job = await post('upload', { gcode });
    expect(job.file).toBeTruthy();
    const startJob = () => post('start', { file: job.file, confirmed: true });
    const saved = moon.state.data;
    moon.state.data += 'G28';
    expect((await startJob()).error).toBe('upload-unknown');
    moon.state.data = saved;
    moon.state.target = 1;
    expect((await startJob()).error).toBe('moon-heat');
    moon.state.target = 0;
    moon.state.temperature = 80;
    expect((await startJob()).error).toBe('moon-heat');
    moon.state.temperature = 20;
    moon.state.homed = 'xy';
    expect((await startJob()).error).toBe('moon-axes');
    const home = { action: 'home', axis: 'Z', confirm: true };
    expect((await post('motion', home)).error).toBe('moon-motion');
    expect(await post('motion', { ...home, holderRemoved: true })).toEqual({ ok: true });
    expect(JSON.parse(fake.seen.at(-1)!.body)).toEqual({ script: 'G28 Z' });
    moon.state.homed = 'xyz';
    const jog = { action: 'jog', axis: 'X', step: 1, speed: 2, confirm: true };
    expect(await post('motion', jog)).toEqual({ ok: true });
    expect(JSON.parse(fake.seen.at(-1)!.body)).toEqual({ script: 'G90\nG1 X11 F120\nM400' });
    expect(await post('motion', { ...jog, axis: 'Z', step: -0.05, speed: 1 })).toEqual({ ok: true });
    expect(JSON.parse(fake.seen.at(-1)!.body)).toEqual({ script: 'G90\nG1 Z4.95 F60\nM400' });
    for (const bad of [{ clearance: 5.1 }, { axis: 'X\nG28' }, { speed: 100 }, { axis: 'Z', step: -5 }, { confirm: false }])
      expect((await post('motion', { ...jog, ...bad })).error).toBe('moon-motion');
    moon.state.print = 'printing';
    moon.state.filename = 'another.gcode';
    for (const action of ['cancel', 'pause', 'resume']) expect((await post(action)).error).toBe('moon-job');
    expect((await post('motion', jog)).error).toBe('moon-job');
    expect((await startJob()).error).toBe('moon-job');
    moon.state.print = 'standby';
    moon.state.failStart = true;
    expect((await startJob()).error).toBe('moon-uncertain');
    expect((await startJob()).error).toBe('upload-unknown');
    expect(fake.seen.filter((r) => r.url.startsWith('/printer/print/start'))).toHaveLength(1);
  });
  it('subscribes with header authentication, merges deltas and replaces stale state on reconnect', async () => {
    const fake = await fakeServer(fakeMoonraker('MKEY').handle);
    fakes.push(fake);
    const ws = new WebSocketServer({ server: fake.server, path: '/websocket' });
    await start([fake.host]);
    const p = await addPrinter({ ...calibrated(), firmware: 'klipper' });
    const url = '/api/links/' + p.id;
    await app.inject({ method: 'PUT', url, payload: { kind: 'moonraker', url: 'http://' + fake.host, apiKey: 'MKEY' } });
    const subscriptions: string[] = [];
    const snapshots: (() => void)[] = [];
    ws.on('connection', (socket, req) => {
      socket.on('message', (data) => {
        subscriptions.push([req.url, req.headers['x-api-key'], JSON.parse(data.toString()).method].join(' '));
        snapshots.push(() => socket.send(
          JSON.stringify({
            id: 1,
            result: { status: { webhooks: { state: 'ready' }, toolhead: { position: [subscriptions.length, 7, 8] }, configfile: { config: { printer: { secret: 'hidden' } } } } },
          }),
        ));
      });
    });
    const read = async () => (await app.inject(url + '/live')).json();
    expect((await read()).live).toBeNull();
    await expect.poll(() => snapshots.length, { timeout: 3000 }).toBe(1);
    snapshots[0]!();
    await expect.poll(async () => (await read()).live?.position).toEqual([1, 7, 8]);
    const first = [...ws.clients][0]!;
    first.send(JSON.stringify({ method: 'notify_status_update', params: [{ toolhead: { homed_axes: 'xyz' } }, 1] }));
    await expect.poll(async () => (await read()).live?.homed).toBe('xyz');
    expect(JSON.stringify(await read())).not.toMatch(/hidden|MKEY/);
    first.terminate();
    await expect.poll(async () => (await read()).live, { interval: 25 }).toBeNull();
    await expect.poll(() => snapshots.length, { timeout: 3000 }).toBe(2);
    snapshots[1]!();
    await expect.poll(async () => (await read()).live?.position).toEqual([2, 7, 8]);
    expect((await read()).live.homed).toBe('');
    expect(subscriptions).toEqual(Array(2).fill('/websocket MKEY printer.objects.subscribe'));
    expect(fake.seen.every((r) => r.method === 'GET')).toBe(true);
    await app.inject({ method: 'DELETE', url });
    ws.close();
  });
  it('reframes MJPEG without forwarding camera headers', async () => {
    const data = Buffer.concat([Buffer.from('X-Secret: private'), Buffer.from([255, 216, 255, 1, 255, 217])]);
    const output: Buffer[] = [];
    for await (const part of frames(new Response(data), 'safe')) output.push(part);
    expect(output[0]?.toString()).toContain('--safe');
    expect(output[0]?.toString()).not.toContain('private');
  });
  it('permits only same-origin snapshot paths and rejects credentialed URLs', () => {
    const base = 'https://printer.example/';
    expect(cameraUrl('/webcam/?action=snapshot', base)).toBe(base + 'webcam/?action=snapshot');
    for (const input of [
      '//other.example/webcam/?action=snapshot',
      '/printer/gcode/script',
      'https://user:pass@printer.example/webcam/?action=snapshot',
      '/webcam/?action=snapshot&key=x',
    ])
      expect(cameraUrl(input, base)).toBeNull();
  });
});
