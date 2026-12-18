// SPDX-License-Identifier: AGPL-3.0-only
import { simplify, type Vec2 } from '@inkplot/core';

// Two-pass Zhang-Suen thinning on a padded binary mask. Index neighbours
// clockwise from north. Test the same neighbourhood once per mask, not per pixel.
function removable(mask: number, pass: number) {
  let neighbours = 0, runs = 0;
  for (let d = 0; d < 8; d++) {
    if (!(mask & (1 << d))) continue;
    neighbours++;
    if (!(mask & (1 << ((d + 1) % 8)))) runs++;
  }
  if (neighbours < 2 || neighbours > 6 || runs !== 1) return false;
  const n = mask & 1, e = mask & 4, s = mask & 16, w = mask & 64;
  return pass ? !(n && w && (e || s)) : !(e && s && (n || w));
}
const rules = [0, 1].map(pass => Array.from({ length: 256 }, (_, m) => removable(m, pass)));

/** White paper, dark ink. Null means the complexity budget was exceeded. */
export function traceInk(gray: Uint8Array, width: number, height: number, threshold: number, smoothing: number): Vec2[][] | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 1024 || height > 1024 || gray.length !== width * height) return null;
  const stride = width + 2;
  const mask = new Uint8Array(stride * (height + 2));
  const ink: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (gray[y * width + x]! >= threshold) continue;
    const i = (y + 1) * stride + x + 1;
    mask[i] = 1;
    ink.push(i);
    if (ink.length > 180000) return null;
  }
  const offsets = [-stride, 1-stride, 1, stride+1, stride, stride-1, -1, -stride-1];
  const neighbours = (i: number) => {
    let m = 0;
    for (let d = 0; d < 8; d++) m |= mask[i + offsets[d]!]! << d;
    return m;
  };
  for (let round = 0; ; round++) {
    if (round === 32) return null;
    let changed = false;
    for (const rule of rules) {
      const remove = ink.filter(i => mask[i] && rule[neighbours(i)]);
      for (const i of remove) mask[i] = 0;
      if (remove.length) changed = true;
    }
    if (!changed) break;
  }

  // Walk each undirected edge once. Stop at junctions instead of guessing
  // which pen stroke crossed which. Closed loops require a second pass.
  const edges = new Uint8Array(mask.length);
  const degree = new Uint8Array(mask.length);
  for (const i of ink) {
    if (!mask[i]) continue;
    const m = neighbours(i);
    for (let d = 0; d < 8; d++) {
      if (!(m & (1 << d))) continue;
      if (d % 2 && (m & ((1 << (d-1)) | (1 << ((d+1)%8))))) continue;
      edges[i] = edges[i]! | (1 << d);
      degree[i] = degree[i]! + 1;
    }
  }
  const point = (i: number): Vec2 => [(i % stride) - 0.5, Math.floor(i / stride) - 0.5];
  const paths: Vec2[][] = [];
  let points = 0;
  for (const loops of [false, true]) for (const start of ink) {
    if (!mask[start] || (degree[start] === 2) !== loops) continue;
    if (!degree[start]) paths.push([point(start)]);
    if (paths.length > 3000) return null;
    while (edges[start]) {
      const line = [point(start)];
      let i = start;
      do {
        const d = 31 - Math.clz32(edges[i]!);
        edges[i] = edges[i]! & ~(1 << d);
        i += offsets[d]!;
        edges[i] = edges[i]! & ~(1 << ((d + 4) % 8));
        line.push(point(i));
        if (++points > 60000 || line.length > 5000) return null;
      } while (degree[i] === 2 && edges[i]);
      const reduced = simplify(line, smoothing);
      paths.push(reduced.length < 4 && i === start ? line : reduced);
    }
  }
  return paths;
}
