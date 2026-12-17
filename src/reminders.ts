import { catalogs, type Locale } from './locales/index.ts';

// Practice reminders for a calendar app. The file is built only from the date,
// the interface language and a random identifier. It never sees the secret.
export const REMINDER_DAYS = [1, 3, 7, 21] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
// Floating local time: the calendar shows it at this hour wherever it is opened.
const local = (d: Date) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const escapeText = (s: string) => s.replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n');

// RFC 5545 limits lines to 75 octets; continuation lines start with a space.
export function fold(line: string): string {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const char of line) {
    const code = char.codePointAt(0)!;
    const bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    const limit = out.length ? 74 : 75;
    if (size + bytes > limit) {
      out.push(current);
      current = '';
      size = 0;
    }
    current += char;
    size += bytes;
  }
  out.push(current);
  return out.join('\r\n ');
}

// Same time of day as now, rounded up to a quarter hour and kept between 08:00 and 20:00.
export function reminderTimes(now: Date): Date[] {
  const minutes = Math.min(
    20 * 60,
    Math.max(8 * 60, Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15),
  );
  return REMINDER_DAYS.map(
    (days) =>
      new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + days,
        Math.floor(minutes / 60),
        minutes % 60,
      ),
  );
}

export function reminders(now: Date, locale: Locale, id: () => string): string {
  const { title, text } = catalogs[locale].reminders;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PassTale//Practice reminders//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const start of reminderTimes(now)) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${id()}@passtale.invalid`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${local(start)}`,
      'DURATION:PT10M',
      `SUMMARY:${escapeText(title)}`,
      `DESCRIPTION:${escapeText(text)}`,
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escapeText(title)}`,
      'TRIGGER:PT0M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
