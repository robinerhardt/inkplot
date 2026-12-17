// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isValidId } from '@inkplot/core';

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'NotFoundError';
  }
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

  async put(id: string, data: unknown): Promise<T> {
    const item = this.spec.validate(data);
    if (this.spec.idOf(item) !== id) throw new BadRequestError('Id in body does not match the URL');
    await writeFileAtomic(this.file(id), JSON.stringify(item));
    return item;
  }

  /**
   * Soft delete: moved to .trash/<collection>/ so accidental deletions can be recovered by hand.
   * Collections with `hardDelete` remove the file for good.
   */
  async remove(id: string): Promise<void> {
    const f = this.file(id);
    try {
      if (this.spec.hardDelete) await fs.unlink(f);
      else await fs.rename(f, path.join(this.trash, `${id}.${Date.now()}.json`));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
      throw e;
    }
  }

  async ids(): Promise<string[]> {
    return (await fs.readdir(this.dir)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(isValidId);
  }
}
