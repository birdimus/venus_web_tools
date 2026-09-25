export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Drops on `zone` call `onFile(file)` with the first file, or with every
// file as an array when `multiple` is set (a clip list takes many at once).
export function setupDrop(zone, onFile, dragClass = 'is-drag', { multiple = false } = {}) {
  for (const type of ['dragenter', 'dragover']) {
    zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.add(dragClass); });
  }
  for (const type of ['dragleave', 'drop']) {
    zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.remove(dragClass); });
  }
  zone.addEventListener('drop', (e) => {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (!files.length) return;
    if (multiple) onFile(files); else onFile(files[0]);
  });
}

// ---------- range inputs ----------
// Readout text comes from formatters[id] if given, else from the input's
// data-decimals (default 0), data-prefix and data-suffix; it fills <output for="id">.

const rangeFormatters = new WeakMap(); // root -> { id: (value, input) => text }

function formatRange(input, formatters) {
  const value = Number(input.value);
  const custom = formatters && formatters[input.id];
  if (custom) return custom(value, input);
  const { decimals = '0', prefix = '', suffix = '' } = input.dataset;
  return `${prefix}${value.toFixed(Number(decimals))}${suffix}`;
}

// Call after setting a range's value from script, which fires no input event.
export function syncRange(input, formatters = rangeFormatters.get(input.getRootNode())) {
  // WebKit/Blink have no native filled track part (Firefox has ::-moz-range-progress).
  const min = Number(input.min || 0), max = Number(input.max || 100), value = Number(input.value);
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, percent))}%`);
  const text = formatRange(input, formatters);
  input.setAttribute('aria-valuetext', text);
  const output = input.id && input.getRootNode().querySelector(`output[for="${input.id}"]`);
  if (output) output.value = text;
}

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
