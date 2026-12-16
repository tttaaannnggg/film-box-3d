// Drop times, shared by the archive (app.js) and /drops: a release drops at 00:00 America/Los_Angeles on its
// date (tools/release.py DROP_TZ), whatever the viewer's own time zone. Boxes and releases that haven't dropped
// stay hidden (archive) or sealed (drops) even though their data is already in the repo.
const TZ = 'America/Los_Angeles';
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
// LA wall clock minus UTC at instant t (ms)
function tzOffset(t) {
  const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}

// the instant (ms) a release dated YYYY-MM-DD drops; midnight is never inside an LA DST gap
export function dropTime(date) {
  const [y, m, d] = date.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d);
  return wall - tzOffset(wall - tzOffset(wall));
}

// Fake clock for checking drops: ?now=<ISO 8601>, honoured only on this machine and Mari's tailnet preview of the
// worktree (the public site and the LAN mirror ignore it, so it can't be used to peek). The fake clock keeps
// running from that instant.
export const PREVIEW_HOSTS = ['127.0.0.1', 'localhost', '100.122.218.15'];
export const isPreview = PREVIEW_HOSTS.includes(location.hostname);
const fake = isPreview ? Date.parse(new URLSearchParams(location.search).get('now') ?? '') : NaN;
const loaded = Date.now();
export const now = () => (Number.isFinite(fake) ? fake + Date.now() - loaded : Date.now());
export const isFake = Number.isFinite(fake);

// ?preview=1 (preview hosts only): items that aren't in any release yet (boxes.json entries without a drop date)
// show up anyway: in the archive, and on the drops page as one extra released pack (drops.js); ?preview=<id>,<id>,...
// makes that pack of exactly those items (e.g. a tin next to cartons). null when off, true or a list of ids.
const previewParam = isPreview ? new URLSearchParams(location.search).get('preview') : null;
export const preview = previewParam ? (previewParam === '1' ? true : previewParam.split(',')) : null;

export const dropped = (date, t = now()) => !!date && dropTime(date) <= t;
