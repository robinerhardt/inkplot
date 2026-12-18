// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Backups: zip archives of every collection plus settings ("inkplot-backup", version 1), downloaded
 * on request and written to a folder on a schedule (Settings → Backups).
 *
 * The manifest records a SHA-256 hash of every other entry. It tells whether anything changed
 * since the last backup (an unchanged state is not backed up again), and a restore refuses an
 * archive whose contents no longer match it.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { BadRequestError, NotFoundError, writeFileAtomic } from './store.js';

export const MANIFEST = 'inkplot-backup.json';

export interface BackupManifest {
  format: 'inkplot-backup';
  version: 1;
  createdAt: string;
  /** SHA-256 over every other entry (see contentHash); missing in older backups. */
  contentHash?: string;
  /** Entries per collection. */
  items?: Record<string, number>;
}

export type BackupEvery = 'off' | 'day' | 'week';
export interface BackupSchedule {
  every: BackupEvery;
  /** How many backups the folder keeps; older ones are deleted. */
  keep: number;
}
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = { every: 'day', keep: 7 };
export const BACKUP_KEEP_RANGE = { min: 1, max: 100 } as const;

/** Checks a schedule from the settings, adding problems to `issues`. */
export function validateBackupSchedule(v: unknown, issues: string[]): BackupSchedule {
  if (v === undefined) return DEFAULT_BACKUP_SCHEDULE;
  const d = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  if (!['off', 'day', 'week'].includes(d.every as string)) issues.push('$.backups.every: invalid');
  const keep = d.keep;
  if (typeof keep !== 'number' || !Number.isInteger(keep) || keep < BACKUP_KEEP_RANGE.min || keep > BACKUP_KEEP_RANGE.max) {
    issues.push(`$.backups.keep: expected a whole number from ${BACKUP_KEEP_RANGE.min} to ${BACKUP_KEEP_RANGE.max}`);
  }
  return { every: d.every as BackupEvery, keep: keep as number };
}

/** SHA-256 over every entry except the manifest, in name order. */
export function contentHash(files: Readonly<Record<string, Uint8Array>>): string {
  const h = createHash('sha256');
  for (const name of Object.keys(files)
    .filter((n) => n !== MANIFEST)
    .sort()) {
    const data = files[name]!;
    h.update(`${name}\n${data.length}\n`);
    h.update(data);
  }
  return h.digest('hex');
}

/** The zip for `files` (paths in the archive → contents), with its manifest. */
export function makeArchive(files: Readonly<Record<string, Uint8Array>>, createdAt: Date): { zip: Uint8Array; manifest: BackupManifest } {
  const items: Record<string, number> = {};
  for (const name of Object.keys(files)) {
    const slash = name.indexOf('/');
    if (slash > 0) items[name.slice(0, slash)] = (items[name.slice(0, slash)] ?? 0) + 1;
  }
  const manifest: BackupManifest = { format: 'inkplot-backup', version: 1, createdAt: createdAt.toISOString(), contentHash: contentHash(files), items };
  return { zip: zipSync({ ...files, [MANIFEST]: strToU8(JSON.stringify(manifest)) }, { level: 6 }), manifest };
}

/** The manifest of a backup archive, or null if it has none (only that entry is unpacked). */
export function readManifest(zip: Uint8Array): BackupManifest | null {
  try {
    const entries = unzipSync(zip, { filter: (f) => f.name === MANIFEST && (f.compression !== 0 || f.size === f.originalSize) && f.originalSize < 64 * 1024 });
    const m = entries[MANIFEST];
    if (!m) return null;
    const parsed = JSON.parse(strFromU8(m)) as BackupManifest;
    return parsed?.format === 'inkplot-backup' ? parsed : null;
  } catch {
    return null;
  }
}

/** Date and time (UTC) in a file name: 2026-12-18-09-30-00. */
export const fileStamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[:T]/g, '-');

const NAME = /^inkplot-backup-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?\.zip$/;

export interface BackupInfo {
  name: string;
  createdAt: string;
  /** Bytes. */
  size: number;
}

export interface BackupStatus {
  /** The folder on the server (INKPLOT_BACKUP_DIR). */
  dir: string;
  backups: BackupInfo[];
  /** When the next automatic backup is due (made only if something changed); null when off. */
  next: string | null;
  /** The last automatic backup that failed, until one succeeds. */
  lastError: { at: string; message: string } | null;
}

const DAY = 24 * 3600_000;
const PERIOD: Record<Exclude<BackupEvery, 'off'>, number> = { day: DAY, week: 7 * DAY };

interface Log {
  info(msg: string): void;
  error(obj: unknown, msg?: string): void;
}

/** The backup folder and its schedule. Backups are made one at a time. */
export class BackupFolder {
  /** When the schedule last looked for changes (ms); an unchanged state waits a whole period. */
  private checkedAt = 0;
  private lastError: BackupStatus['lastError'] = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly dir: string,
    private readonly opts: {
      /** Everything to back up: archive paths → contents. */
      files: () => Promise<Record<string, Uint8Array>>;
      schedule: () => Promise<BackupSchedule>;
      now?: () => number;
      log?: Log;
    },
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  private one<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.catch(() => undefined).then(task);
    this.queue = run;
    return run;
  }

  /** The path of a backup; only names InkPlot gives its backups are accepted. */
  file(name: string): string {
    if (!NAME.test(name)) throw new BadRequestError('Invalid backup name');
    return path.join(this.dir, name);
  }

  /** The backups in the folder, newest first. */
  async list(): Promise<BackupInfo[]> {
    const found: (BackupInfo & { seq: number })[] = [];
    for (const name of await fs.readdir(this.dir)) {
      const m = NAME.exec(name);
      if (!m) continue;
      const st = await fs.stat(path.join(this.dir, name)).catch(() => null);
      if (!st?.isFile()) continue;
      found.push({ name, createdAt: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`, size: st.size, seq: Number(m[7] ?? 1) });
    }
    return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.seq - a.seq).map(({ seq: _, ...info }) => info);
  }

  async read(name: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.file(name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`Backup ${name}`);
      throw e;
    }
  }

  async remove(name: string): Promise<void> {
    const file = this.file(name);
    await this.one(async () => {
      try {
        await fs.unlink(file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`Backup ${name}`);
        throw e;
      }
    });
  }

  async status(): Promise<BackupStatus> {
    const schedule = await this.opts.schedule();
    const backups = await this.list();
    let next: string | null = null;
    if (schedule.every !== 'off') {
      const due = this.lastRun(backups) + PERIOD[schedule.every];
      next = new Date(Math.max(due, this.now())).toISOString();
    }
    return { dir: this.dir, backups, next, lastError: this.lastError };
  }

  private lastRun(backups: readonly BackupInfo[]): number {
    return Math.max(this.checkedAt, backups[0] ? Date.parse(backups[0].createdAt) : 0);
  }

  /** Back up now, changed or not, and keep the newest `keep` backups. */
  create(): Promise<BackupInfo> {
    return this.one(async () => this.write(await this.opts.files(), (await this.opts.schedule()).keep));
  }

  /** The scheduled backup, if one is due and something changed since the last backup. */
  runIfDue(): Promise<BackupInfo | null> {
    return this.one(async () => {
      const schedule = await this.opts.schedule();
      if (schedule.every === 'off') return null;
      const backups = await this.list();
      const now = this.now();
      if (now - this.lastRun(backups) < PERIOD[schedule.every]) return null;
      const checkedBefore = this.checkedAt;
      this.checkedAt = now;
      try {
        const files = await this.opts.files();
        const newest = backups[0];
        if (newest && readManifest(await this.read(newest.name))?.contentHash === contentHash(files)) {
          this.lastError = null;
          return null;
        }
        const info = await this.write(files, schedule.keep);
        this.lastError = null;
        this.opts.log?.info(`Automatic backup ${info.name} written`);
        return info;
      } catch (e) {
        // Tried again at the next check.
        this.checkedAt = checkedBefore;
        this.lastError = { at: new Date(now).toISOString(), message: e instanceof Error ? e.message : String(e) };
        this.opts.log?.error(e, 'Automatic backup failed');
        return null;
      }
    });
  }

  private async write(files: Record<string, Uint8Array>, keep: number): Promise<BackupInfo> {
    const createdAt = new Date(this.now());
    const { zip } = makeArchive(files, createdAt);
    const stamp = fileStamp(createdAt);
    const taken = new Set(await fs.readdir(this.dir));
    let name = `inkplot-backup-${stamp}.zip`;
    for (let seq = 2; taken.has(name); seq++) name = `inkplot-backup-${stamp}-${seq}.zip`;
    await writeFileAtomic(path.join(this.dir, name), zip);
    for (const old of (await this.list()).slice(Math.max(1, keep))) await fs.rm(path.join(this.dir, old.name), { force: true });
    return { name, createdAt: createdAt.toISOString().replace(/\.\d{3}Z$/, '.000Z'), size: zip.length };
  }

  /** Look for a due backup a minute after start, then every `everyMs`. */
  start(everyMs = 15 * 60_000, firstMs = 60_000): void {
    if (this.timer) return;
    const tick = (delay: number) => {
      this.timer = setTimeout(() => {
        void this.runIfDue().finally(() => {
          if (this.timer) tick(everyMs);
        });
      }, delay);
      this.timer.unref();
    };
    tick(firstMs);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
