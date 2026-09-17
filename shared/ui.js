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

// WebKit/Blink have no native "filled" part of a range track (Firefox has
// ::-moz-range-progress), so the fill is a gradient stop driven by --range-fill.
export function syncRangeFill(input) {
  const min = Number(input.min || 0), max = Number(input.max || 100), value = Number(input.value);
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
  input.style.setProperty('--range-fill', `${Math.max(0, Math.min(100, percent))}%`);
}

// Keep --range-fill current for every range input under `root`. Call
// syncRangeFill(input) yourself after setting a range's value from script.
export function initRangeFills(root = document) {
  for (const input of root.querySelectorAll('input[type="range"]')) syncRangeFill(input);
  root.addEventListener('input', (e) => { if (e.target.type === 'range') syncRangeFill(e.target); });
}
