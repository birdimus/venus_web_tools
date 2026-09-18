export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? (v < 10 ? 1 : 0) : 0)} ${units[i]}`;
}

export function sanitizeName(name) {
  return (name || 'packed-texture').replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'packed-texture';
}
