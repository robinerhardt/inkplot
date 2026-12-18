// SPDX-License-Identifier: AGPL-3.0-only
import { Checker, COLOR_RE, isPoint, ValidationError } from '../validate.js';
import { parsePathData } from '../geometry/svgpath.js';
import { DOCUMENT_FORMAT, DOCUMENT_VERSION, type InkDocument, type Pen } from './types.js';

/** At most this many pens in the library of saved pens. */
export const MAX_SAVED_PENS = 64;

/** The library of saved pens (kept with the settings), checked like a document's pens. */
export function validateSavedPens(data: unknown): Pen[] {
  const c = new Checker();
  const out: Pen[] = [];
  if (c.arr('$.pens', data, MAX_SAVED_PENS)) {
    const ids = new Set<string>();
    data.forEach((p, i) => {
      const path = `$.pens[${i}]`;
      if (!c.obj(path, p)) return;
      if (c.id(`${path}.id`, p.id)) {
        if (ids.has(p.id)) c.fail(`${path}.id`, 'duplicate id');
        ids.add(p.id);
      }
      c.str(`${path}.name`, p.name, 100);
      if (typeof p.color !== 'string' || !COLOR_RE.test(p.color)) c.fail(`${path}.color`, 'expected #rrggbb');
      c.num(`${path}.width`, p.width, 0.01, 20);
      out.push({ id: p.id as string, name: p.name as string, color: p.color as string, width: p.width as number });
    });
  }
  if (c.issues.length) throw new ValidationError(c.issues);
  return out;
}

/** Whether two pens are the same pen for the library: name, colour and width. */
export function samePen(a: Pick<Pen, 'name' | 'color' | 'width'>, b: Pick<Pen, 'name' | 'color' | 'width'>): boolean {
  return a.name.trim() === b.name.trim() && a.color.toLowerCase() === b.color.toLowerCase() && Math.abs(a.width - b.width) < 1e-9;
}

const MAX_PAGE_MM = 2000;
const MAX_OBJECTS = 200_000;
const MAX_POINTS_PER_STROKE = 100_000;

/** Validate untrusted JSON (from disk, upload or network) as an InkPlot document. Throws ValidationError. */
export function validateDocument(data: unknown): InkDocument {
  const c = new Checker();
  if (!c.obj('$', data)) c.throwIfAny();
  const d = data as Record<string, unknown>;
  if (d.format !== DOCUMENT_FORMAT) c.fail('$.format', `expected "${DOCUMENT_FORMAT}"`);
  if (d.version !== DOCUMENT_VERSION) c.fail('$.version', `unsupported version ${String(d.version)}`);
  c.id('$.id', d.id);
  c.str('$.name', d.name, 300);
  c.str('$.createdAt', d.createdAt, 40);
  c.str('$.updatedAt', d.updatedAt, 40);
  const penIds = new Set<string>();
  if (c.arr('$.pens', d.pens, 64)) {
    if (d.pens.length === 0) c.fail('$.pens', 'at least one pen is required');
    d.pens.forEach((p, i) => {
      const path = `$.pens[${i}]`;
      if (!c.obj(path, p)) return;
      if (c.id(`${path}.id`, p.id)) penIds.add(p.id);
      c.str(`${path}.name`, p.name, 100);
      if (typeof p.color !== 'string' || !COLOR_RE.test(p.color)) c.fail(`${path}.color`, 'expected #rrggbb');
      c.num(`${path}.width`, p.width, 0.01, 20);
    });
  }
  let objectCount = 0;
  const ids = new Set<string>();
  const checkObject = (path: string, o: unknown, depth: number): void => {
    if (++objectCount > MAX_OBJECTS) {
      if (objectCount === MAX_OBJECTS + 1) c.fail(path, 'too many objects');
      return;
    }
    if (depth > 32) return c.fail(path, 'groups nested too deeply');
    if (!c.obj(path, o)) return;
    if (c.id(`${path}.id`, o.id)) {
      if (ids.has(o.id)) c.fail(`${path}.id`, 'duplicate id');
      ids.add(o.id);
    }
    if (c.obj(`${path}.transform`, o.transform)) {
      const t = o.transform;
      c.num(`${path}.transform.x`, t.x, -1e5, 1e5);
      c.num(`${path}.transform.y`, t.y, -1e5, 1e5);
      c.num(`${path}.transform.rotation`, t.rotation, -36000, 36000);
      c.num(`${path}.transform.scaleX`, t.scaleX, -1e4, 1e4);
      c.num(`${path}.transform.scaleY`, t.scaleY, -1e4, 1e4);
    }
    if (o.penId !== undefined && (typeof o.penId !== 'string' || !penIds.has(o.penId)))
      c.fail(`${path}.penId`, 'unknown pen');
    c.optStr(`${path}.name`, o.name, 200);
    c.optBool(`${path}.locked`, o.locked);
    c.optBool(`${path}.hidden`, o.hidden);
    c.optBool(`${path}.plot`, o.plot);
    switch (o.type) {
      case 'path':
        if (c.str(`${path}.d`, o.d, 5_000_000)) {
          try {
            parsePathData(o.d);
          } catch (e) {
            c.fail(`${path}.d`, (e as Error).message);
          }
        }
        checkFill(c, `${path}.fill`, o.fill);
        break;
      case 'rect':
        c.num(`${path}.width`, o.width, 0, 1e5);
        c.num(`${path}.height`, o.height, 0, 1e5);
        c.optNum(`${path}.radius`, o.radius, 0, 1e5);
        checkFill(c, `${path}.fill`, o.fill);
        break;
      case 'ellipse':
        c.num(`${path}.rx`, o.rx, 0, 1e5);
        c.num(`${path}.ry`, o.ry, 0, 1e5);
        checkFill(c, `${path}.fill`, o.fill);
        break;
      case 'line':
        c.num(`${path}.x2`, o.x2, -1e5, 1e5);
        c.num(`${path}.y2`, o.y2, -1e5, 1e5);
        break;
      case 'ink':
        if (c.arr(`${path}.strokes`, o.strokes, 500_000)) {
          o.strokes.forEach((s, i) => {
            const sp = `${path}.strokes[${i}]`;
            if (!c.obj(sp, s)) return;
            if (s.sourcePressure !== undefined && c.arr(`${sp}.sourcePressure`, s.sourcePressure, MAX_POINTS_PER_STROKE)) {
              if (!s.sourcePressure.every(Number.isFinite)) c.fail(`${sp}.sourcePressure`, 'expected finite values');
            }
            if (!c.arr(`${sp}.points`, s.points, MAX_POINTS_PER_STROKE)) return;
            for (let j = 0; j < s.points.length; j++) {
              const p = s.points[j];
              if (!isPoint(p)) {
                c.fail(`${sp}.points[${j}]`, 'expected [x, y, t?, p?, tiltX?, tiltY?]');
                break;
              }
            }
          });
        }
        if (o.signature !== undefined && c.obj(`${path}.signature`, o.signature)) {
          c.id(`${path}.signature.id`, o.signature.id);
          c.str(`${path}.signature.name`, o.signature.name, 200);
        }
        break;
      case 'text':
        c.str(`${path}.text`, o.text, 200_000);
        c.num(`${path}.xHeight`, o.xHeight, 0.1, 500);
        c.num(`${path}.width`, o.width, 0, 1e5);
        c.oneOf(`${path}.align`, o.align, ['left', 'center', 'right', 'justify'] as const);
        c.num(`${path}.lineHeight`, o.lineHeight, 0.3, 10);
        if (o.writingMode !== undefined) c.oneOf(`${path}.writingMode`, o.writingMode, ['horizontal', 'vertical'] as const);
        if (o.height !== undefined) c.num(`${path}.height`, o.height, 0, 1e5);
        if (o.ruby !== undefined) c.bool(`${path}.ruby`, o.ruby);
        if (o.paragraphSpacing !== undefined) c.num(`${path}.paragraphSpacing`, o.paragraphSpacing, 0, 10);
        if (o.indent !== undefined) c.num(`${path}.indent`, o.indent, 0, 1000);
        if (o.continued !== undefined) c.bool(`${path}.continued`, o.continued);
        if (o.ruling !== undefined && c.obj(`${path}.ruling`, o.ruling)) {
          c.num(`${path}.ruling.pitch`, o.ruling.pitch, 1, 200);
          if (o.ruling.cell !== undefined) c.num(`${path}.ruling.cell`, o.ruling.cell, 1, 200);
        }
        if (c.obj(`${path}.font`, o.font)) {
          const f = o.font;
          if (f.kind === 'single-line') c.str(`${path}.font.fontId`, f.fontId, 64);
          else if (f.kind === 'handwriting') {
            c.id(`${path}.font.profileId`, f.profileId);
            c.id(`${path}.font.styleId`, f.styleId);
          } else c.fail(`${path}.font.kind`, 'expected single-line or handwriting');
        }
        if (c.obj(`${path}.variation`, o.variation)) {
          c.oneOf(`${path}.variation.preset`, o.variation.preset, ['exact', 'consistent', 'neat', 'natural', 'casual', 'varied'] as const);
          c.num(`${path}.variation.intensity`, o.variation.intensity, 0, 2);
          c.num(`${path}.variation.seed`, o.variation.seed, 0, 2 ** 32);
          if (o.variation.connect !== undefined) c.bool(`${path}.variation.connect`, o.variation.connect);
        }
        break;
      case 'image':
        if (c.str(`${path}.href`, o.href, 30_000_000) && !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]*$/.test(o.href))
          c.fail(`${path}.href`, 'only PNG/JPEG data URLs are allowed');
        c.num(`${path}.width`, o.width, 0, 1e5);
        c.num(`${path}.height`, o.height, 0, 1e5);
        break;
      case 'group':
        if (c.arr(`${path}.children`, o.children)) o.children.forEach((ch, i) => checkObject(`${path}.children[${i}]`, ch, depth + 1));
        break;
      default:
        c.fail(`${path}.type`, `unknown object type ${String(o.type)}`);
    }
  };
  if (c.arr('$.pages', d.pages, 2000)) {
    if (d.pages.length === 0) c.fail('$.pages', 'at least one page is required');
    d.pages.forEach((p, i) => {
      const path = `$.pages[${i}]`;
      if (!c.obj(path, p)) return;
      c.id(`${path}.id`, p.id);
      c.num(`${path}.width`, p.width, 10, MAX_PAGE_MM);
      c.num(`${path}.height`, p.height, 10, MAX_PAGE_MM);
      if (c.obj(`${path}.margins`, p.margins))
        for (const k of ['top', 'right', 'bottom', 'left'] as const) c.num(`${path}.margins.${k}`, p.margins[k], 0, MAX_PAGE_MM / 2);
      if (c.obj(`${path}.background`, p.background)) {
        c.oneOf(`${path}.background.kind`, p.background.kind, ['none', 'grid', 'lines', 'dots'] as const);
        c.num(`${path}.background.spacing`, p.background.spacing, 1, 100);
      }
      if (p.guides !== undefined && c.obj(`${path}.guides`, p.guides)) {
        for (const axis of ['x', 'y'] as const)
          if (c.arr(`${path}.guides.${axis}`, p.guides[axis], 200)) p.guides[axis].forEach((g, k) => c.num(`${path}.guides.${axis}[${k}]`, g, -MAX_PAGE_MM, MAX_PAGE_MM * 2));
      }
      if (p.marks !== undefined && c.arr(`${path}.marks`, p.marks, 500))
        p.marks.forEach((m, k) => {
          const mp = `${path}.marks[${k}]`;
          if (!c.obj(mp, m)) return;
          const coord = (key: string, v: unknown) => c.num(`${mp}.${key}`, v, -MAX_PAGE_MM, MAX_PAGE_MM * 2);
          const size = (key: string, v: unknown) => c.num(`${mp}.${key}`, v, 0, MAX_PAGE_MM * 2);
          switch (m.kind) {
            case 'box':
              coord('x', m.x);
              coord('y', m.y);
              size('width', m.width);
              size('height', m.height);
              break;
            case 'line':
              coord('x1', m.x1);
              coord('y1', m.y1);
              coord('x2', m.x2);
              coord('y2', m.y2);
              break;
            case 'rules':
              coord('x', m.x);
              coord('y', m.y);
              size('width', m.width);
              size('height', m.height);
              c.num(`${mp}.pitch`, m.pitch, 1, 200);
              if (m.vertical !== undefined) c.bool(`${mp}.vertical`, m.vertical);
              break;
            case 'cells':
              coord('x', m.x);
              coord('y', m.y);
              c.int(`${mp}.cols`, m.cols, 1, 200);
              c.int(`${mp}.rows`, m.rows, 1, 200);
              c.num(`${mp}.cell`, m.cell, 1, 200);
              c.num(`${mp}.gap`, m.gap, 0, 200);
              if (m.vertical !== undefined) c.bool(`${mp}.vertical`, m.vertical);
              break;
            default:
              c.fail(`${mp}.kind`, 'expected box, line, rules or cells');
          }
        });
      if (c.arr(`${path}.layers`, p.layers, 256)) {
        if (p.layers.length === 0) c.fail(`${path}.layers`, 'at least one layer is required');
        p.layers.forEach((l, j) => {
          const lp = `${path}.layers[${j}]`;
          if (!c.obj(lp, l)) return;
          c.id(`${lp}.id`, l.id);
          c.str(`${lp}.name`, l.name, 200);
          c.bool(`${lp}.visible`, l.visible);
          c.bool(`${lp}.locked`, l.locked);
          if (l.penId !== undefined && (typeof l.penId !== 'string' || !penIds.has(l.penId))) c.fail(`${lp}.penId`, 'unknown pen');
          if (c.arr(`${lp}.objects`, l.objects)) l.objects.forEach((o, k) => checkObject(`${lp}.objects[${k}]`, o, 0));
        });
      }
    });
  }
  if (d.letter !== undefined && c.obj('$.letter', d.letter)) {
    const l = d.letter;
    c.str('$.letter.template', l.template, 64);
    if (c.obj('$.letter.fields', l.fields))
      for (const [key, value] of Object.entries(l.fields)) {
        c.oneOf(`$.letter.fields.${key}`, key, ['body', 'recipient', 'name', 'sender', 'date', 'greeting'] as const);
        c.str(`$.letter.fields.${key}`, value, 200_000);
      }
    if (c.obj('$.letter.font', l.font)) {
      if (l.font.kind === 'single-line') c.str('$.letter.font.fontId', l.font.fontId, 64);
      else if (l.font.kind === 'handwriting') {
        c.id('$.letter.font.profileId', l.font.profileId);
        c.id('$.letter.font.styleId', l.font.styleId);
      } else c.fail('$.letter.font.kind', 'expected single-line or handwriting');
    }
    c.num('$.letter.xHeight', l.xHeight, 0.1, 500);
    c.num('$.letter.lineHeight', l.lineHeight, 0.3, 10);
    c.num('$.letter.paragraphSpacing', l.paragraphSpacing, 0, 10);
    c.num('$.letter.indent', l.indent, 0, 1000);
    c.oneOf('$.letter.align', l.align, ['left', 'center', 'right', 'justify'] as const);
    if (c.obj('$.letter.variation', l.variation)) {
      c.oneOf('$.letter.variation.preset', l.variation.preset, ['exact', 'consistent', 'neat', 'natural', 'casual', 'varied'] as const);
      c.num('$.letter.variation.intensity', l.variation.intensity, 0, 2);
      c.num('$.letter.variation.seed', l.variation.seed, 0, 2 ** 32);
      if (l.variation.connect !== undefined) c.bool('$.letter.variation.connect', l.variation.connect);
    }
    if (l.followRuling !== undefined) c.bool('$.letter.followRuling', l.followRuling);
    if (l.signature !== undefined && c.obj('$.letter.signature', l.signature)) {
      c.id('$.letter.signature.id', l.signature.id);
      c.num('$.letter.signature.width', l.signature.width, 5, 300);
    }
  }
  c.throwIfAny();
  return data as InkDocument;
}

function checkFill(c: Checker, path: string, f: unknown): void {
  if (f === undefined) return;
  if (!c.obj(path, f)) return;
  if (f.mode === 'none') return;
  if (f.mode !== 'hatch') return c.fail(`${path}.mode`, 'expected none or hatch');
  c.num(`${path}.spacing`, f.spacing, 0.1, 100);
  c.num(`${path}.angle`, f.angle, -360, 360);
  c.optBool(`${path}.crossHatch`, f.crossHatch);
}
