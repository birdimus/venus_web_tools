// Small DOM helpers shared by the tool pages. Presentation only: no image
// processing lives here.

// Save a Blob under `name` via a temporary object URL.
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Drag-and-drop onto `zone`: toggles `dragClass` while a drag hovers and hands
// the first dropped file to `onFile`.
export function setupDrop(zone, onFile, dragClass = 'is-drag') {
  for (const type of ['dragenter', 'dragover']) {
    zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.add(dragClass); });
  }
  for (const type of ['dragleave', 'drop']) {
    zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.remove(dragClass); });
  }
  zone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files[0];
    if (file) onFile(file);
  });
}

// ---------- range inputs ----------
// Markup: <input type="range" id="x"> with an optional <output for="x">.
// The readout text comes from `formatters[id]` if given, else from the input's
// data attributes: data-decimals (default 0), data-prefix, data-suffix.

const rangeFormatters = new WeakMap(); // root -> { id: (value, input) => text }

function formatRange(input, formatters) {
  const value = Number(input.value);
  const custom = formatters && formatters[input.id];
  if (custom) return custom(value, input);
  const { decimals = '0', prefix = '', suffix = '' } = input.dataset;
  return `${prefix}${value.toFixed(Number(decimals))}${suffix}`;
}

// Bring one range's fill, readout and aria-valuetext up to date. Call it after
// setting a range's value from script (that fires no input event).
export function syncRange(input, formatters = rangeFormatters.get(input.getRootNode())) {
  // WebKit/Blink have no native "filled" part of a range track (Firefox has
  // ::-moz-range-progress), so the fill is a gradient stop driven by --range-fill.
  const min = Number(input.min || 0), max = Number(input.max || 100), value = Number(input.value);
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, percent))}%`);
  const text = formatRange(input, formatters);
  input.setAttribute('aria-valuetext', text);
  const output = input.id && input.getRootNode().querySelector(`output[for="${input.id}"]`);
  if (output) output.value = text;
}

// Keep every range under `root` in sync from one delegated listener.
export function initRanges(root = document, formatters = {}) {
  rangeFormatters.set(root, formatters);
  const syncAll = () => { for (const input of root.querySelectorAll('input[type="range"]')) syncRange(input, formatters); };
  root.addEventListener('input', (e) => { if (e.target.type === 'range') syncRange(e.target, formatters); });
  // Browsers restore form values on back/forward and reload without firing events.
  window.addEventListener('pageshow', syncAll);
  syncAll();
}

// ---------- design tokens for canvas drawing ----------
// Canvas 2D cannot use var(): read the computed token values once.
export function readTokens(...names) {
  const style = getComputedStyle(document.documentElement), out = {};
  for (const name of names) out[name] = style.getPropertyValue(name).trim();
  return out;
}

// A token colour as [r, g, b] bytes, whatever notation the stylesheet used.
export function tokenRGB(name) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = readTokens(name)[name];
  ctx.fillRect(0, 0, 1, 1);
  return Array.from(ctx.getImageData(0, 0, 1, 1).data.subarray(0, 3));
}
