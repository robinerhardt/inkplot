// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { isValidId } from '@inkplot/core';

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'NotFoundError';
  }
}

/** The item changed since the version the client edited (If-Match did not match): HTTP 412. */
export class ConflictError extends Error {
  constructor(
    what: string,
    readonly etag: string,
  ) {
    super(`${what} was changed elsewhere`);
    this.name = 'ConflictError';
  }
}

/** Version tag of a stored item: a hash of its file, as an HTTP entity tag. */
export function etagOf(raw: string): string {
  return `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`;
}

/** Whether an If-Match header names the version stored as `raw`. */
function matches(ifMatch: string, raw: string): boolean {
  const tag = etagOf(raw);
  return ifMatch.split(',').some((t) => t.trim().replace(/^W\//, '') === tag);
}

export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

/** Write atomically: temp file in the same directory, fsync, rename. */
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.open(tmp, 'w', 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.rename(tmp, file);
}

export interface CollectionSpec<T, S> {
  name: string;
  validate(data: unknown): T;
  idOf(item: T): string;
  summarize(item: T): S;
  /** Delete files at once instead of moving them to the trash (signatures). */
  hardDelete?: boolean;
}

/** A directory of `<id>.json` files. Ids are validated so they can never escape the directory. */
export class JsonCollection<T, S> {
  readonly dir: string;
  readonly trash: string;

  constructor(
    root: string,
    readonly spec: CollectionSpec<T, S>,
  ) {
    this.dir = path.join(root, spec.name);
    this.trash = path.join(root, '.trash', spec.name);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.trash, { recursive: true, mode: 0o700 });
  }

  private file(id: string): string {
    if (!isValidId(id)) throw new BadRequestError('Invalid id');
    const f = path.join(this.dir, `${id}.json`);
    if (path.dirname(f) !== this.dir) throw new BadRequestError('Invalid id');
    return f;
  }

  async list(): Promise<S[]> {
    const names = await fs.readdir(this.dir);
    const out: S[] = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      const id = n.slice(0, -5);
      if (!isValidId(id)) continue;
      try {
        out.push(this.spec.summarize(await this.get(id)));
      } catch {
        // Skip unreadable/invalid files instead of failing the whole listing.
      }
    }
    return out;
  }

  async get(id: string): Promise<T> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file(id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
      throw e;
    }
    return this.spec.validate(JSON.parse(raw));
  }

  async getRaw(id: string): Promise<string> {
    try {
      return await fs.readFile(this.file(id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
      throw e;
    }
  }

  private writing = new Map<string, Promise<unknown>>();

  /**
   * Write an item. With `ifMatch` (an entity tag from an earlier read or write) the write only
   * happens if the stored item is still that version, so edits from two devices or tabs never
   * overwrite each other unseen. A missing item is written either way: edits to something
   * deleted elsewhere come back instead of being lost. Writes to one id run one at a time.
   */
  async put(id: string, data: unknown, ifMatch?: string): Promise<{ item: T; etag: string }> {
    const item = this.spec.validate(data);
    if (this.spec.idOf(item) !== id) throw new BadRequestError('Id in body does not match the URL');
    const file = this.file(id);
    const previous = this.writing.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      if (ifMatch && ifMatch !== '*') {
        const current = await fs.readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
        if (current !== null && !matches(ifMatch, current)) throw new ConflictError(`${this.spec.name}/${id}`, etagOf(current));
      }
      const raw = JSON.stringify(item);
      await writeFileAtomic(file, raw);
      return { item, etag: etagOf(raw) };
    });
    this.writing.set(id, run);
    try {
      return await run;
    } finally {
      if (this.writing.get(id) === run) this.writing.delete(id);
    }
  }

  /**
   * Soft delete: moved to .trash/<collection>/ so accidental deletions can be recovered by hand.
   * Collections with `hardDelete` remove the file for good.
   */
  /** Delete an item; with `ifMatch`, only if it is still that version (as for `put`). */
  async remove(id: string, ifMatch?: string): Promise<void> {
    const f = this.file(id);
    const previous = this.writing.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      try {
        if (ifMatch && ifMatch !== '*') {
          const current = await fs.readFile(f, 'utf8');
          if (!matches(ifMatch, current)) throw new ConflictError(`${this.spec.name}/${id}`, etagOf(current));
        }
        if (this.spec.hardDelete) await fs.unlink(f);
        else await fs.rename(f, path.join(this.trash, `${id}.${Date.now()}.json`));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
        throw e;
      }
    });
    this.writing.set(id, run);
    try {
      await run;
    } finally {
      if (this.writing.get(id) === run) this.writing.delete(id);
    }
  }

  async ids(): Promise<string[]> {
    return (await fs.readdir(this.dir)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(isValidId);
  }
}
