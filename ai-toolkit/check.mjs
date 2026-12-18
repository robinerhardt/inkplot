// SPDX-License-Identifier: AGPL-3.0-only
// Only the keywords in the bundled, trusted schema. Input never supplies a schema.
export function check(data, schema) {
  function visit(v, rule, path) {
    const fail = () => {
      throw Error(path);
    };
    if ('const' in rule && v !== rule.const) fail();
    if (rule.enum && !rule.enum.includes(v)) fail();
    if (rule.type === 'object') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) fail();
      for (const k of rule.required) if (!Object.hasOwn(v, k)) fail(path);
      for (const k of Object.keys(v)) {
        if (!Object.hasOwn(rule.properties, k)) fail();
        visit(v[k], rule.properties[k], path + '.' + k);
      }
    }
    if (rule.type === 'array') {
      if (!Array.isArray(v) || v.length < rule.minItems || v.length > rule.maxItems || (rule.not && v.length === 5)) fail();
      v.forEach((value, i) => visit(value, rule.items ?? rule.prefixItems[i], path + '[' + i + ']'));
    }
    if (rule.type === 'number' && (!Number.isFinite(v) || v < rule.minimum || v > rule.maximum)) fail();
    if (rule.type === 'boolean' && typeof v !== 'boolean') fail();
    if (
      rule.type === 'string' &&
      (typeof v !== 'string' || !v.trim() || v.length > rule.maxLength || /\p{Cc}/u.test(v) || (rule.pattern && !/^[a-zA-Z0-9_-]+$/.test(v)))
    )
      fail();
  }
  visit(data, schema, '$');
  const ids = new Set(),
    counts = new Map(),
    segmenter = new Intl.Segmenter();
  let total = 0,
    active = false;
  for (const [i, s] of data.styles[0].samples.entries()) {
    const fail = () => {
      throw Error('$.styles[0].samples[' + i + ']');
    };
    const g = s.grapheme;
    if (
      [...segmenter.segment(g)].length > 12 ||
      ids.has(s.id) ||
      g !== g.normalize('NFC') ||
      /\s/u.test(g) ||
      ([...segmenter.segment(g)].length === 1) !== (s.kind === 'glyph')
    )
      fail();
    if (s.source.exact && !['capture', 'goodnotes'].includes(s.source.type)) fail();
    ids.add(s.id);
    counts.set(g, (counts.get(g) ?? 0) + 1);
    if (counts.get(g) > 40) fail();
    active ||= s.weight > 0;
    let last = 0,
      n = 0;
    for (const stroke of s.strokes)
      for (const p of stroke.points) {
        if (++total > 200000 || ++n > 2048 || (p.length > 2 && p[2] < last)) fail();
        last = p[2] ?? last;
      }
    for (const [side, actual] of [
      ['entry', s.strokes[0].points[0]],
      ['exit', s.strokes.at(-1).points.at(-1)],
    ]) {
      if (s.joins?.[side] && (!s[side] || Math.hypot(s[side][0] - actual[0], s[side][1] - actual[1]) > 0.1)) fail();
    }
  }
  if (!active) throw Error('$.styles[0].samples');
}
