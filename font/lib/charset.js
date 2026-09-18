// Charset presets and resolution for the Font Atlas Generator. The table
// mirrors venus core/font/src/charset.rs (font_tool's presets): keep the two
// in sync. DOM-free (runs under jsc).

// id, label, inclusive codepoint ranges.
export const PRESETS = [
  { id: 'ascii', label: 'ASCII', ranges: [[0x0020, 0x007e]] },
  { id: 'latin', label: 'Latin-1', ranges: [[0x0020, 0x007e], [0x00a0, 0x00ff]] },
  { id: 'latin_extended_a', label: 'Latin Extended-A', ranges: [[0x0100, 0x017f]] },
  { id: 'latin_extended_b', label: 'Latin Extended-B', ranges: [[0x0180, 0x024f]] },
  { id: 'cyrillic', label: 'Cyrillic', ranges: [[0x0400, 0x04ff]] },
  { id: 'greek', label: 'Greek', ranges: [[0x0370, 0x03ff]] },
  { id: 'hiragana', label: 'Hiragana', ranges: [[0x3040, 0x309f]] },
  { id: 'katakana', label: 'Katakana', ranges: [[0x30a0, 0x30ff]] },
  { id: 'cjk_common', label: 'CJK Unified', ranges: [[0x4e00, 0x9fff]] },
  { id: 'korean_hangul', label: 'Hangul', ranges: [[0xac00, 0xd7af]] },
  { id: 'arabic', label: 'Arabic', ranges: [[0x0600, 0x06ff]] },
  { id: 'hebrew', label: 'Hebrew', ranges: [[0x0590, 0x05ff]] },
  { id: 'thai', label: 'Thai', ranges: [[0x0e00, 0x0e7f]] },
  { id: 'symbols', label: 'Symbols & arrows', ranges: [[0x2000, 0x206f], [0x2190, 0x21ff], [0x2200, 0x22ff]] },
  { id: 'box_drawing', label: 'Box drawing', ranges: [[0x2500, 0x257f]] },
  { id: 'currency', label: 'Currency', ranges: [[0x20a0, 0x20cf]] },
];

// Codepoints a preset covers (before deduplication with ASCII).
export function presetCount(id) {
  const p = PRESETS.find(x => x.id === id);
  if (!p) return 0;
  let n = 0;
  for (const [a, b] of p.ranges) n += b - a + 1;
  return n;
}

// "U+2190-21FF, 0x4E00-4FFF, 20AC" -> [[0x2190, 0x21ff], [0x4e00, 0x4fff], [0x20ac, 0x20ac]].
// Anything that does not parse is skipped; ends are clamped to U+10FFFF and ordered.
export function parseRanges(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;\s]+/)) {
    if (!part) continue;
    const m = /^(?:u\+|0x)?([0-9a-f]{1,6})(?:-(?:u\+|0x)?([0-9a-f]{1,6}))?$/i.exec(part);
    if (!m) continue;
    let a = parseInt(m[1], 16), b = m[2] ? parseInt(m[2], 16) : a;
    if (a > b) [a, b] = [b, a];
    if (b > 0x10ffff) b = 0x10ffff;
    if (a > 0x10ffff) continue;
    out.push([a, b]);
  }
  return out;
}

// Presets + extra characters + extra ranges -> sorted unique Uint32Array,
// ASCII 0x20-0x7E always included, control characters and surrogates dropped.
export function resolve(presetIds, extraChars, extraRanges) {
  const set = new Set();
  const add = (cp) => { if (cp >= 0x20 && !(cp >= 0xd800 && cp <= 0xdfff) && cp <= 0x10ffff) set.add(cp); };
  for (let cp = 0x20; cp <= 0x7e; cp++) set.add(cp);
  for (const id of presetIds || []) {
    const p = PRESETS.find(x => x.id === id);
    if (!p) continue;
    for (const [a, b] of p.ranges) for (let cp = a; cp <= b; cp++) add(cp);
  }
  for (const ch of String(extraChars || '')) add(ch.codePointAt(0));
  for (const [a, b] of extraRanges || []) for (let cp = a; cp <= b; cp++) add(cp);
  return Uint32Array.from(set).sort();
}
