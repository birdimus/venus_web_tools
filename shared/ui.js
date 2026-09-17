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
