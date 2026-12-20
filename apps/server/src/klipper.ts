// SPDX-License-Identifier: AGPL-3.0-only
import { cameraUrl } from './camera.js';
import WebSocket from 'ws';
import { calibrationStatus, withinPenTravel, setupDip, setupDestination, type PrinterProfile } from '@inkplot/core';
import type { Caller, StoredLink } from './links.js';
import { LinkError } from './link-error.js';

type Fields = Record<string, unknown>;
const object = (v: unknown): Fields => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {});
const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const label = (v: unknown) => (typeof v === 'string' ? v.slice(0, 160) : '');
const xyz = (v: unknown): number[] => (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every(Number.isFinite) ? (v.slice(0, 3) as number[]) : []);
const objects = {
  webhooks: ['state', 'state_message'],
  toolhead: ['position', 'axis_minimum', 'axis_maximum', 'homed_axes'],
  gcode_move: ['gcode_position', 'homing_origin', 'speed_factor'],
  print_stats: ['state', 'filename', 'message', 'print_duration'],
  virtual_sdcard: ['progress', 'file_position', 'is_active'],
  idle_timeout: ['state'],
  pause_resume: ['is_paused'],
  heaters: ['available_heaters'],
  extruder: ['temperature', 'target'],
  heater_bed: ['temperature', 'target'],
};
const query = Object.entries(objects)
  .map(([k, v]) => k + '=' + v.join(','))
  .join('&');

export function snapshot(raw: Fields, profile: PrinterProfile) {
  const tool = object(raw.toolhead),
    move = object(raw.gcode_move),
    web = object(raw.webhooks);
  const stats = object(raw.print_stats),
    card = object(raw.virtual_sdcard);
  const config = object(object(raw.configfile).config);
  const sections = new Set(Object.keys(config).map((k) => k.toLowerCase()));
  const overrides = (...names: string[]) => names.some((n) => sections.has('gcode_macro ' + n));
  // Never run arbitrary macro names from printer configuration. Mainsail can
  // retain all three native Klipper commands under these exact aliases.
  const native = sections.has('pause_resume') && !overrides('restore_gcode_state', 'save_gcode_state', 'clear_pause');
  const controls = native && !overrides('pause', 'resume', 'cancel_print');
  const baseControls = native && ['pause', 'resume', 'cancel_print'].every(name => {
    const matches = Object.keys(config).filter(k => k.toLowerCase() === 'gcode_macro ' + name);
    return matches.length === 1 && !overrides(name + '_base') &&
      object(config[matches[0]!]).rename_existing === name.toUpperCase() + '_BASE';
  });
  const homing = sections.has('printer') && !sections.has('homing_override') && !overrides('g28');
  const position = xyz(tool.position),
    min = xyz(tool.axis_minimum),
    max = xyz(tool.axis_maximum);
  const homed = label(tool.homed_axes);
  const origin = xyz(move.homing_origin),
    current = xyz(move.gcode_position);
  const names = object(raw.heaters).available_heaters;
  const heaters = ['extruder', 'heater_bed']
    .filter((k) => raw[k] !== undefined)
    .map((k) => ({
      name: k,
      temperature: number(object(raw[k]).temperature),
      target: number(object(raw[k]).target),
    }));
  // Unknown auxiliary heaters and incomplete telemetry fail closed.
  const cold =
    Array.isArray(names) &&
    names.length > 0 &&
    names.every((k) => heaters.some((h) => h.name === k)) &&
    heaters.every((h) => h.target === 0 && h.temperature !== null && h.temperature >= 0 && h.temperature <= 40);
  const L = profile.limits;
  const low = [L.xMin, L.yMin, L.zMin],
    high = [L.xMax, L.yMax, L.zMax];
  const envelope = min.length === 3 && max.length === 3 && low.every((v, i) => v >= min[i]! && high[i]! <= max[i]! && v < high[i]!);
  const coordinatesAgree = position.length === 3 && position.every((v, i) => origin[i] === 0 && Math.abs(v - current[i]!) < 0.001);
  const aligned = coordinatesAgree && position.every((v, i) => v >= low[i]! && v <= high[i]!);
  // Read-only measurements include small endstop deviations and do not depend on paper calibration.
  const measurementEnvelope = min.length === 3 && max.length === 3 &&
    position.every((v, i) => min[i]! < max[i]! && v >= min[i]! - 0.05 && v <= max[i]! + 0.05);
  const ready =
    web.state === 'ready' &&
    profile.firmware === 'klipper' &&
    sections.has('printer') &&
    sections.has('virtual_sdcard') &&
    !overrides('g1', 'g90', 'g21', 'm400', 'turn_off_heaters', 'sdcard_print_file', 'm23', 'm24') &&
    move.speed_factor === 1;
  const idle =
    ['standby', 'complete', 'cancelled'].includes(label(stats.state)) &&
    card.is_active === false &&
    (!sections.has('pause_resume') || object(raw.pause_resume).is_paused === false) &&
    ['Idle', 'Ready'].includes(label(object(raw.idle_timeout).state));
  const reason = !ready ? 'configuration' : !cold ? 'heat' : !envelope ? 'limits' : homed !== 'xyz' ? 'axes' : !aligned ? 'position' : null;
  const elapsed = number(stats.print_duration),
    progress = number(card.progress);
  const remaining = elapsed !== null && progress && progress > 0 && progress <= 1 ? Math.round((elapsed * (1 - progress)) / progress) : null;
  return {
    klipper: label(web.state),
    warning: label(stats.message) || (web.state !== 'ready' ? label(web.state_message) : ''),
    job: label(stats.state),
    file: label(stats.filename),
    filePosition: number(card.file_position),
    progress,
    elapsed,
    remaining,
    min,
    max,
    position,
    homed,
    heaters,
    controls,
    baseControls,
    canDip: !overrides('g4'),
    idle,
    reason,
    canMeasure: ready && cold && idle && homed === 'xyz' && coordinatesAgree && measurementEnvelope,
    canHome: ready && cold && idle && homing,
    individual: ['cartesian', 'corexy', 'corexz'].includes(label(object(config.printer).kinematics)),
    canJog:
      !reason &&
      idle &&
      calibrationStatus(profile).dryRunReady &&
      profile.pen.zUp !== null &&
      profile.pen.zUp >= L.zMin &&
      profile.pen.zUp <= L.zMax &&
      (profile.pen.zDown === null || profile.pen.zDown < profile.pen.zUp),
  };
}

export async function fresh(c: Caller, profile: PrinterProfile) {
  const raw = object(object(await c('GET', 'printer/objects/query?' + query + '&configfile=config')).status);
  return snapshot(raw, profile);
}

type Status = ReturnType<typeof snapshot>;
export function guard(s: Status, requireIdle = true) {
  if (s.reason) throw new LinkError(409, 'moon-' + s.reason);
  if (requireIdle && !s.idle) throw new LinkError(409, 'moon-job');
}

export function manual(s: Status, profile: PrinterProfile, b: Fields): string {
  if (b.action === 'setup-dip') {
    const expected = xyz(b.position);
    const plan = setupDip(profile, s.position, b.stage === 'inspect');
    if (!plan || !s.canDip || !s.canMeasure || b.confirm !== true || (b.stage !== 'inspect' && b.stage !== 'dot') ||
        !s.position.every((v,i) => Math.abs(v - expected[i]!) < 0.001 && v >= s.min[i]! && v <= s.max[i]!) ||
        s.position[0]! < profile.limits.xMin || s.position[0]! > profile.limits.xMax ||
        s.position[1]! < profile.limits.yMin || s.position[1]! > profile.limits.yMax ||
        plan.bottom < s.min[2]! || plan.top > s.max[2]! || plan.bottom !== b.bottom || plan.top !== b.top)
      throw new LinkError(409, 'moon-motion');
    return ['G90', 'G1 Z' + plan.bottom + ' F' + plan.feed, 'M400', b.stage === 'inspect' ? 'G4 P2000' : 'G4 P100',
      'G1 Z' + plan.top + ' F' + plan.feed, 'M400'].join('\n');
  }
  if (b.action === 'setup-target') {
    const expected = xyz(b.position);
    const center = b.stage === 'center';
    const target = b.target;
    if (b.confirm !== true || !s.canMeasure || !s.position.every((v, i) => Math.abs(v - expected[i]!) < 0.001) ||
        (center ? b.penRemoved !== true || target !== null :
          b.stage !== 'paper' || !Array.isArray(target) || target.length !== 2 || !target.every(Number.isFinite) || number(b.clearance) === null))
      throw new LinkError(409, 'moon-motion');
    const plan = setupDestination(profile, s, Array.isArray(target) ? [target[0], target[1]] : null, number(b.clearance) ?? 0);
    if (!plan || plan.x !== b.x || plan.y !== b.y || plan.raiseTo !== b.raiseTo) throw new LinkError(409, 'moon-limits');
    const lift = plan.raiseTo === null ? '' : 'G1 Z' + plan.raiseTo + ' F' + plan.zFeed + '\nM400\n';
    return 'G90\n' + lift + 'G1 X' + plan.x + ' Y' + plan.y + ' F' + plan.xyFeed + '\nM400';
  }
  const axis = b.axis;
  if (b.confirm !== true || (axis !== 'X' && axis !== 'Y' && axis !== 'Z' && axis !== 'XYZ')) throw new LinkError(400, 'moon-motion');
  if (b.action === 'home') {
    if ((b.once !== true && !profile.allowHoming) || !s.canHome || b.holderRemoved !== true || (axis !== 'XYZ' && !s.individual) || (axis === 'Z' && !(s.homed.includes('x') && s.homed.includes('y'))))
      throw new LinkError(409, 'moon-motion');
    return axis === 'XYZ' ? 'G28' : 'G28 ' + axis;
  }
  if (b.action === 'setup-jog') return setupJog(s, profile, b);
  guard(s);
  const step = number(b.step),
    speed = number(b.speed);
  const L = profile.limits,
    up = profile.pen.zUp,
    down = profile.pen.zDown;
  const z = axis === 'Z';
  if (
    !s.canJog ||
    up === null ||
    b.action !== 'jog' ||
    axis === 'XYZ' ||
    !step ||
    !speed ||
    speed <= 0 ||
    ![0.01, 0.05, 0.1, 1, 5, 10].includes(Math.abs(step)) ||
    (z && Math.abs(step) > 1) ||
    speed > (z ? Math.min(2, profile.maxFeeds.z, profile.feeds.z) : Math.min(20, profile.maxFeeds.xy, profile.feeds.travel)) ||
    speed * 60 < 1 ||
    (!z && s.position[2]! < Math.max(up,number(b.clearance)??up))
  )
    throw new LinkError(409, 'moon-motion');
  const i = 'XYZ'.indexOf(axis);
  const value = Number((s.position[i]! + step).toFixed(3));
  if (!withinPenTravel(profile, s.position, axis, value) || value < [L.xMin, L.yMin, Math.max(L.zMin, down ?? up)][i]! || value > [L.xMax, L.yMax, L.zMax][i]!) throw new LinkError(409, 'moon-limits');
  return 'G90\nG1 ' + axis + value + ' F' + Math.floor(speed * 60) + '\nM400';
}

/** A confirmed, single-axis setup move. This never satisfies plot calibration. */
function setupJog(s: Status, profile: PrinterProfile, b: Fields): string {
  const { axis, stage } = b;
  const step = number(b.step);
  const expected = xyz(b.position);
  if (!s.canMeasure || expected.length !== 3 || !s.position.every((v, i) => Math.abs(v - expected[i]!) < 0.001) ||
      !step || (axis !== 'X' && axis !== 'Y' && axis !== 'Z')) throw new LinkError(409, 'moon-motion');

  if (stage === 'insert') {
    if (axis !== 'Z' || step !== 5) throw new LinkError(409, 'moon-motion');
  } else if (stage === 'contact' || stage === 'lift') {
    const allowed = stage === 'contact' ? [-0.1, -0.05, 0.05, 0.1, 1] : [0.1, 1];
    if (axis !== 'Z' || !allowed.includes(step)) throw new LinkError(409, 'moon-motion');
  } else if (stage === 'paper') {
    const lift = profile.pen.zUp;
    if (axis === 'Z' || ![0.1, 1, 5, 10].includes(Math.abs(step)) || !profile.calibration['pen-clearance']?.done ||
        lift === null || s.position[2]! < Math.max(lift, number(b.clearance) ?? lift))
      throw new LinkError(409, 'moon-motion');
  } else {
    throw new LinkError(409, 'moon-motion');
  }

  const i = 'XYZ'.indexOf(axis);
  const limits = profile.limits;
  const low = [limits.xMin, limits.yMin, limits.zMin];
  const high = [limits.xMax, limits.yMax, limits.zMax];
  if (!s.position.every((v, j) => v >= Math.max(low[j]!, s.min[j]!) - 0.05 && v <= Math.min(high[j]!, s.max[j]!) + 0.05))
    throw new LinkError(409, 'moon-limits');
  const target = Number((s.position[i]! + step).toFixed(3));
  const contactFloor = profile.pen.zDown !== null && axis === 'Z' && step < 0 ? profile.pen.zDown : -Infinity;
  if (!withinPenTravel(profile, s.position, axis, target) || target < Math.max(low[i]!, s.min[i]!, contactFloor) || target > Math.min(high[i]!, s.max[i]!))
    throw new LinkError(409, 'moon-limits');
  const speed = axis === 'Z' ? Math.min(1, profile.feeds.z, profile.maxFeeds.z) : Math.min(20, profile.feeds.travel, profile.maxFeeds.xy);
  if (speed * 60 < 1) throw new LinkError(409, 'moon-motion');
  return 'G90\nG1 ' + axis + target + ' F' + Math.floor(speed * 60) + '\nM400';
}

/** One read-only subscription per open dashboard. No command queue, even on reconnect. */
export class Monitor {
  private socket?: WebSocket;
  private raw?: Fields;
  private retry = 500;
  private timer?: NodeJS.Timeout;
  private lastRead = Date.now();
  private closed = false;
  private lastPong = Date.now();
  private heartbeat: NodeJS.Timeout;
  private identity = '';
  cameras: { name: string; url: string | null; stream: boolean }[] = [];
  constructor(
    private link: StoredLink,
    private call: Caller,
    private dispose: () => void,
  ) {
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastRead > 30000) return this.close();
      if (this.socket?.readyState === WebSocket.OPEN) {
        if (Date.now() - this.lastPong > 12000) this.socket.terminate();
        else this.socket.ping();
      }
    }, 4000);
    this.connect();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.heartbeat);
    this.socket?.terminate();
    this.dispose();
  }
  read(p: PrinterProfile) {
    this.lastRead = Date.now();
    return {
      identity: this.identity,
      cameras: this.cameras.map((c) => ({ name: c.name, available: !!c.url, stream: c.stream })),
      live: this.raw && Date.now() - this.lastPong <= 12000 ? snapshot(this.raw, p) : null,
    };
  }
  private connect() {
    const url = new URL('websocket', this.link.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = (this.socket = new WebSocket(url, {
      handshakeTimeout: 5000,
      maxPayload: 1048576,
      perMessageDeflate: false,
      followRedirects: false,
      headers: this.link.apiKey ? { 'X-Api-Key': this.link.apiKey } : {},
    }));
    const timeout = setTimeout(() => ws.terminate(), 10000);
    this.lastPong = Date.now();
    ws.on('pong', () => {
      this.lastPong = Date.now();
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearTimeout(timeout);
      this.raw = undefined;
      this.identity = '';
      this.cameras = [];
      if (this.closed) return;
      this.timer = setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(15000, this.retry * 2);
    });
    ws.on('open', () => {
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'printer.objects.subscribe', params: { objects: { ...objects, configfile: ['config'] } } }));
      void this.call('GET', 'printer/info')
        .then((data) => {
          const i = object(data);
          if (this.socket === ws) this.identity = [label(i.hostname), label(i.software_version)].filter(Boolean).join(' · ');
        })
        .catch(() => {});
      void this.call('GET', 'server/webcams/list')
        .then((data) => {
          const list = object(data).webcams;
          if (this.socket === ws && Array.isArray(list))
            this.cameras = list.slice(0, 8).map((entry) => {
              const c = object(entry);
              const stream = cameraUrl(c.stream_url, this.link.url, 'stream');
              return { name: label(c.name), url: c.enabled === true ? (stream ?? cameraUrl(c.snapshot_url, this.link.url)) : null, stream: !!stream };
            });
        })
        .catch(() => {});
    });
    ws.on('message', (data, binary) => {
      try {
        if (binary) return ws.terminate();
        const text = data.toString();
        if (this.link.apiKey && text.includes(this.link.apiKey)) return ws.terminate();
        const msg = object(JSON.parse(text));
        if (msg.error || ['notify_klippy_disconnected', 'notify_klippy_shutdown', 'notify_klippy_ready'].includes(label(msg.method))) return ws.terminate();
        if (msg.id === 1) {
          const status = object(object(msg.result).status);
          if (!object(status.webhooks).state) return ws.terminate();
          clearTimeout(timeout);
          this.retry = 500;
          this.raw = status;
        } else if (this.raw && msg.method === 'notify_status_update' && Array.isArray(msg.params)) {
          const update = object(msg.params[0]);
          for (const k of Object.keys(objects))
            if (Object.hasOwn(update, k)) {
              const delta = object(update[k]);
              for (const field of objects[k as keyof typeof objects]) if (Object.hasOwn(delta, field)) object(this.raw[k])[field] = delta[field];
            }
        }
      } catch {
        ws.terminate();
      }
    });
  }
}
