// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

export function cameraUrl(input: unknown, base: string, action: 'stream' | 'snapshot' = 'snapshot') {
  if (typeof input !== 'string' || input.length > 300) return null;
  try {
    const u = new URL(input, base);
    if (u.origin !== new URL(base).origin || u.username || u.password || u.hash) return null;
    return /^\/webcam\d{0,2}\/?$/.test(u.pathname) && u.search === '?action=' + action ? u.href : null;
  } catch {
    return null;
  }
}

// Reframe only JPEGs with our own boundary. Never relay arbitrary multipart headers,
// HTML, cookies or redirects from the camera. The browser renews its session every 20s.
const start = Buffer.from([255, 216, 255]);
const end = Buffer.from([255, 217]);
export async function* frames(response: Response, boundary: string) {
  const reader = response.body!.getReader();
  let buf = Buffer.alloc(0);
  let total = 0;
  let next = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 64 * 1024 * 1024) break;
      buf = Buffer.concat([buf, value]);
      while (buf.length) {
        const a = buf.indexOf(start);
        if (a < 0) {
          buf = buf.subarray(Math.max(0, buf.length - 2));
          break;
        }
        buf = buf.subarray(a);
        const b = buf.indexOf(end, 3);
        if (b < 0) break;
        const frame = buf.subarray(0, b + 2);
        buf = buf.subarray(b + 2);
        if (frame.length > 1024 * 1024) return;
        if (Date.now() >= next) {
          next = Date.now() + 100;
          yield Buffer.concat([Buffer.from('--' + boundary + '\r\nContent-Type: image/jpeg\r\nContent-Length: ' + frame.length + '\r\n\r\n'), frame, Buffer.from('\r\n')]);
        }
      }
      if (buf.length > 1024 * 1024) break;
    }
  } catch {
    /* a disconnect ends this stream */
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function video(response: Response) {
  const boundary = randomUUID();
  return { type: 'multipart/x-mixed-replace; boundary=' + boundary, stream: Readable.from(frames(response, boundary)) };
}
