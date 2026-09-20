// Flag parsing and help rendering from one table per tool, so `--help` and the
// parser can never disagree about what a tool takes.
//
// A spec is { usage, summary, positional, options, notes, examples }. An option
// is { type, def, choices, help, min, max, neg }:
//   flag    --dither, and --no-dither when neg is set
//   int     --size 64        number  --gamma 1.8      string  --out a.png
//   list    --eq 2,2,2,1,1   (numbers)
//   choice  --mode msdf      (choices are the allowed strings)
// Long forms take --name value or --name=value. Anything unknown is a usage
// error: a silently ignored flag is worse than a stopped run.

export class UsageError extends Error {}

const isFlagLike = (s) => s.length > 1 && s.startsWith('-') && !/^-?\d/.test(s.slice(1));

function coerce(name, option, raw) {
  const { type } = option;
  if (type === 'int' || type === 'number') {
    const v = Number(raw);
    if (!Number.isFinite(v)) throw new UsageError(`--${name} wants a number, got "${raw}"`);
    if (type === 'int' && !Number.isInteger(v)) throw new UsageError(`--${name} wants a whole number, got "${raw}"`);
    if (option.min !== undefined && v < option.min) throw new UsageError(`--${name} must be at least ${option.min}`);
    if (option.max !== undefined && v > option.max) throw new UsageError(`--${name} must be at most ${option.max}`);
    return v;
  }
  if (type === 'list') {
    const parts = String(raw).split(',').filter(s => s.length);
    const values = parts.map(p => {
      const v = Number(p);
      if (!Number.isFinite(v)) throw new UsageError(`--${name} wants comma-separated numbers, got "${raw}"`);
      return v;
    });
    if (option.length && values.length !== option.length) throw new UsageError(`--${name} wants ${option.length} comma-separated numbers, got ${values.length}`);
    for (const v of values) {
      if (option.min !== undefined && v < option.min) throw new UsageError(`--${name} values must be at least ${option.min}`);
      if (option.max !== undefined && v > option.max) throw new UsageError(`--${name} values must be at most ${option.max}`);
    }
    return values;
  }
  if (type === 'choice') {
    const v = String(raw);
    if (!option.choices.includes(v)) throw new UsageError(`--${name} must be one of ${option.choices.join(', ')}, got "${raw}"`);
    return v;
  }
  return String(raw);
}

// { positional: [...], opts: {...}, given: Set } — `given` says which options
// were actually typed, so a tool can tell "left at the default" from "set to
// the default".
export function parseArgs(spec, argv) {
  const opts = {}, given = new Set(), positional = [];
  for (const [name, option] of Object.entries(spec.options || {})) {
    opts[name] = option.type === 'flag' ? !!option.def : option.def;
  }
  const repeatable = new Set(Object.entries(spec.options || {}).filter(([, o]) => o.repeat).map(([n]) => n));
  for (const name of repeatable) opts[name] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (!isFlagLike(arg)) { positional.push(arg); continue; }
    let name = arg.replace(/^--?/, ''), inline = null;
    const eq = name.indexOf('=');
    if (eq >= 0) { inline = name.slice(eq + 1); name = name.slice(0, eq); }
    let option = (spec.options || {})[name];
    if (!option && name.startsWith('no-')) {
      const positive = name.slice(3), candidate = (spec.options || {})[positive];
      if (candidate && candidate.type === 'flag' && candidate.neg) {
        if (inline !== null) throw new UsageError(`--${name} takes no value`);
        opts[positive] = false; given.add(positive);
        continue;
      }
    }
    if (!option) {
      const known = Object.keys(spec.options || {});
      const near = known.find(k => k.startsWith(name) || name.startsWith(k));
      throw new UsageError(`unknown option "${arg}"${near ? ` (did you mean --${near}?)` : ''}`);
    }
    if (option.type === 'flag') {
      if (inline !== null && !/^(true|false|1|0|yes|no)$/i.test(inline)) throw new UsageError(`--${name} takes no value`);
      opts[name] = inline === null ? true : /^(true|1|yes)$/i.test(inline);
      given.add(name);
      continue;
    }
    let raw = inline;
    if (raw === null) {
      if (i + 1 >= argv.length) throw new UsageError(`--${name} needs a value`);
      raw = argv[++i];
    }
    const value = coerce(name, option, raw);
    if (option.repeat) opts[name].push(value); else opts[name] = value;
    given.add(name);
  }

  const wanted = spec.positional || [];
  for (let i = 0; i < wanted.length; i++) {
    if (positional[i] === undefined && wanted[i].required) throw new UsageError(`missing <${wanted[i].name}>`);
  }
  if (positional.length > wanted.length && !spec.variadic) {
    throw new UsageError(`unexpected argument "${positional[wanted.length]}"`);
  }
  return { positional, opts, given };
}

function wrap(text, width, indent) {
  const words = String(text).split(/\s+/), lines = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = ''; }
    line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join('\n' + ' '.repeat(indent));
}

function optionSyntax(name, option) {
  const dash = name.length === 1 ? '-' : '--';   // -a, not --a
  if (option.type === 'flag') return option.neg ? `--[no-]${name}` : `${dash}${name}`;
  const placeholder = option.type === 'choice' ? option.choices.join('|') : option.value || (option.type === 'list' ? 'a,b,c' : option.type === 'string' ? 'path' : 'n');
  return `${dash}${name} <${placeholder}>`;
}

function defaultNote(option) {
  if (option.def === undefined || option.def === null) return '';
  if (option.type === 'flag') return option.def ? ' (default on)' : '';
  if (Array.isArray(option.def)) return ` (default ${option.def.join(',')})`;
  return ` (default ${option.def})`;
}

export function helpText(spec) {
  const lines = [];
  if (spec.summary) lines.push(spec.summary, '');
  lines.push('usage:', `  ${spec.usage}`, '');
  const rows = [];
  for (const p of spec.positional || []) rows.push([`  <${p.name}>`, p.help]);
  for (const [name, option] of Object.entries(spec.options || {})) {
    if (option.hidden) continue;
    rows.push([`  ${optionSyntax(name, option)}`, (option.help || '') + defaultNote(option)]);
  }
  const width = Math.min(34, rows.reduce((n, r) => Math.max(n, r[0].length), 0) + 2);
  for (const [left, right] of rows) {
    const pad = left.length + 2 > width ? `${left}\n${' '.repeat(width)}` : left.padEnd(width);
    lines.push(pad + wrap(right, 78 - width, width));
  }
  if (spec.notes && spec.notes.length) { lines.push(''); for (const n of spec.notes) lines.push(wrap(n, 78, 0)); }
  if (spec.examples && spec.examples.length) {
    lines.push('', 'examples:');
    for (const e of spec.examples) lines.push(`  ${e}`);
  }
  lines.push('', 'exit codes: 0 success · 1 usage error · 2 runtime failure');
  return lines.join('\n');
}
