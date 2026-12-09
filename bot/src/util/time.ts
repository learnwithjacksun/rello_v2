/** Convert a wall-clock time in an IANA zone to a UTC Date. */
export function zonedToUtc(local: string, tz: string): Date {
  const asUtc = new Date(local + 'Z');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(asUtc);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const shown = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return new Date(asUtc.getTime() - (shown - asUtc.getTime()));
}
export const validTz = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

// ---------- calendar helpers for the step-by-step scheduler ----------
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export interface Now { y: number; m: number; d: number; h: number; min: number }

/** Current wall-clock time in an IANA zone. */
export function nowIn(tz: string, at = new Date()): Now {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: g('year'), m: g('month'), d: g('day'), h: g('hour'), min: g('minute') };
}
export const yearsAvailable = (now: Now) => [now.y, now.y + 1];
export const monthsAvailable = (y: number, now: Now) => Array.from({ length: 12 }, (_, i) => i + 1).filter((m) => y > now.y || m >= now.m);
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const daysAvailable = (y: number, m: number, now: Now) =>
  Array.from({ length: daysInMonth(y, m) }, (_, i) => i + 1).filter((d) => y > now.y || m > now.m || d >= now.d);
export const to24 = (h12: number, pm: boolean) => (h12 % 12) + (pm ? 12 : 0);
const isToday = (y: number, m: number, d: number, now: Now) => y === now.y && m === now.m && d === now.d;
/** Hours (0-23) still ahead on that day. */
export const hoursAvailable = (y: number, m: number, d: number, now: Now) =>
  Array.from({ length: 24 }, (_, h) => h).filter((h) => !isToday(y, m, d, now) || h >= now.h);
/** Minutes (steps of 5) still ahead in that hour; needs at least one minute of lead time. */
export const minutesAvailable = (y: number, m: number, d: number, h: number, now: Now) =>
  Array.from({ length: 12 }, (_, i) => i * 5).filter((mi) => !(isToday(y, m, d, now) && h === now.h) || mi > now.min);
export const localString = (y: number, m: number, d: number, h: number, mi: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00`;
export function formatLocal(y: number, m: number, d: number, h: number, mi: number, clock: '12' | '24') {
  const mm = String(mi).padStart(2, '0');
  const time = clock === '24' ? `${String(h).padStart(2, '0')}:${mm}` : `${h % 12 || 12}:${mm} ${h >= 12 ? 'PM' : 'AM'}`;
  return `${d} ${MONTHS[m - 1]} ${y}, ${time}`;
}
