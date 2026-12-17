// SPDX-License-Identifier: AGPL-3.0-only
/** Minimal dependency-free validation helpers. Validators throw ValidationError listing every problem found. */

export class ValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid data: ${issues.slice(0, 5).join('; ')}${issues.length > 5 ? ` (+${issues.length - 5} more)` : ''}`);
    this.name = 'ValidationError';
  }
}

/**
 * A captured point: [x, y], [x, y, t], [x, y, t, pressure] or [x, y, t, pressure, tiltX, tiltY].
 * Tilt is in degrees (−90…90) as Pointer Events report it, and only comes with pressure.
 */
export function isPoint(p: unknown, maxLength = 6): boolean {
  if (!Array.isArray(p) || p.length < 2 || p.length > maxLength || p.length === 5) return false;
  if (!p.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  return p.length < 6 || (Math.abs(p[4] as number) <= 90 && Math.abs(p[5] as number) <= 90);
}

export class Checker {
  readonly issues: string[] = [];

  fail(path: string, msg: string): void {
    if (this.issues.length < 200) this.issues.push(`${path}: ${msg}`);
  }

  obj(path: string, v: unknown): v is Record<string, unknown> {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      this.fail(path, 'expected object');
      return false;
    }
    return true;
  }

  arr(path: string, v: unknown, max = 1_000_000): v is unknown[] {
    if (!Array.isArray(v)) {
      this.fail(path, 'expected array');
      return false;
    }
    if (v.length > max) {
      this.fail(path, `too many items (${v.length} > ${max})`);
      return false;
    }
    return true;
  }

  num(path: string, v: unknown, min = -1e9, max = 1e9): v is number {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      this.fail(path, 'expected finite number');
      return false;
    }
    if (v < min || v > max) {
      this.fail(path, `out of range [${min}, ${max}]`);
      return false;
    }
    return true;
  }

  int(path: string, v: unknown, min = -1e9, max = 1e9): v is number {
    if (!this.num(path, v, min, max)) return false;
    if (!Number.isInteger(v)) {
      this.fail(path, 'expected whole number');
      return false;
    }
    return true;
  }

  str(path: string, v: unknown, maxLen = 10_000): v is string {
    if (typeof v !== 'string') {
      this.fail(path, 'expected string');
      return false;
    }
    if (v.length > maxLen) {
      this.fail(path, `string too long (${v.length} > ${maxLen})`);
      return false;
    }
    return true;
  }

  bool(path: string, v: unknown): v is boolean {
    if (typeof v !== 'boolean') {
      this.fail(path, 'expected boolean');
      return false;
    }
    return true;
  }

  optStr(path: string, v: unknown, maxLen = 10_000): boolean {
    return v === undefined || this.str(path, v, maxLen);
  }

  optNum(path: string, v: unknown, min?: number, max?: number): boolean {
    return v === undefined || this.num(path, v, min, max);
  }

  optBool(path: string, v: unknown): boolean {
    return v === undefined || this.bool(path, v);
  }

  oneOf<T extends string>(path: string, v: unknown, options: readonly T[]): v is T {
    if (typeof v !== 'string' || !options.includes(v as T)) {
      this.fail(path, `expected one of ${options.join(', ')}`);
      return false;
    }
    return true;
  }

  id(path: string, v: unknown): v is string {
    if (typeof v !== 'string' || !ID_RE.test(v)) {
      this.fail(path, 'invalid id');
      return false;
    }
    return true;
  }

  throwIfAny(): void {
    if (this.issues.length) throw new ValidationError(this.issues);
  }
}

/** Ids are used as file names on the server, so they are restricted. */
export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id);
}

export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
