// Weeks, shipments and daily packs, derived from releases.json + schedule.json (launch date, weekly pack-skin
// rotation, alternating shipper cartons). tools/release.py implements the same rules in Python from the same
// schedule.json (`release.py weeks` prints the result for checking).
const DAY = 864e5;
const utc = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const isoDate = (t) => new Date(t).toISOString().slice(0, 10);
const monday = (t) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;

// ISO 8601 week id of the week containing UTC day t, e.g. "2026-W51"
function isoWeekId(t) {
  const thursday = t + (3 - ((new Date(t).getUTCDay() + 6) % 7)) * DAY;
  const y = new Date(thursday).getUTCFullYear();
  const w = 1 + Math.floor((thursday - Date.UTC(y, 0, 1)) / (7 * DAY));
  return `${y}-W${String(w).padStart(2, '0')}`;
}

// weeks: [{ n, id, shipper, skin, days: [{ date, release | null, skin }] }] from the launch week up to the newest
// scheduled release's week. Week n runs Monday..Sunday; the launch week starts on the launch day. A day whose
// release hasn't dropped (isDropped(date) false) is a sealed pack: release null, only its date and skin known.
export function makeSchedule(cfg, releases, isDropped) {
  const launch = utc(cfg.launch);
  const m0 = monday(launch);
  const mod = (n, k) => ((n % k) + k) % k;
  const weekIndex = (date) => Math.floor((monday(utc(date)) - m0) / (7 * DAY));
  const packSkin = (n) => cfg.rotation[mod(n, cfg.rotation.length)];
  const shipperSkin = (n) => cfg.shippers[mod(n, cfg.shippers.length)];
  const byDate = new Map();
  for (const r of releases) if (!byDate.has(r.date)) byDate.set(r.date, r);
  const last = Math.max(0, ...releases.map((r) => weekIndex(r.date)));
  const weeks = [];
  for (let n = 0; n <= last; n++) {
    const start = m0 + 7 * n * DAY;
    const days = [];
    for (let t = Math.max(start, launch); t < start + 7 * DAY; t += DAY) {
      const date = isoDate(t);
      const r = byDate.get(date);
      days.push({ date, release: r && isDropped(date) ? r : null, skin: r?.skin ?? packSkin(n) });
    }
    weeks.push({ n, id: isoWeekId(start), shipper: shipperSkin(n), skin: packSkin(n), days });
  }
  return { weekIndex, packSkin, shipperSkin, weeks };
}
