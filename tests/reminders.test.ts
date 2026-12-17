import assert from 'node:assert/strict';
import test from 'node:test';
import { REMINDER_DAYS, fold, reminderTimes, reminders } from '../src/reminders.ts';
import { locales, type Locale } from '../src/locales/index.ts';

const unfold = (ics: string) => ics.replace(/\r\n /g, '');

test('reminders hold four timed events and nothing that could identify the password', () => {
  let n = 0;
  const now = new Date(2026, 11, 17, 14, 7);
  const said = {} as Record<Locale, string>;
  for (const locale of locales) {
    const ics = reminders(now, locale, () => `id-${n++}`);
    assert.ok(ics.endsWith('\r\n'));
    assert.ok(!/[^\r]\n/.test(ics), 'every line ends with CRLF');
    for (const line of ics.split('\r\n')) {
      assert.ok(Buffer.byteLength(line) <= 75, line);
    }
    const flat = unfold(ics);
    assert.equal(flat.match(/BEGIN:VEVENT/g)!.length, 4);
    assert.deepEqual(
      [...flat.matchAll(/DTSTART:(\d{8}T\d{6})\r\n/g)].map((m) => m[1]),
      ['20261218T141500', '20261220T141500', '20261224T141500', '20270107T141500'],
    );
    assert.equal(new Set([...flat.matchAll(/UID:(.*)\r\n/g)].map((m) => m[1])).size, 4);
    assert.match(flat, /DTSTAMP:\d{8}T\d{6}Z\r\n/);
    said[locale] = flat;
  }
  assert.match(said.en, /SUMMARY:Recall your new password/);
  assert.match(said.de, /SUMMARY:Neues Passwort/);
});

test('reminder times stay in waking hours and cross months and years', () => {
  const at = (h: number, m: number) =>
    reminderTimes(new Date(2026, 11, 31, h, m)).map((d) => [
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes(),
    ]);
  assert.deepEqual(at(23, 50)[0], [0, 1, 20, 0]);
  assert.deepEqual(at(5, 0)[0], [0, 1, 8, 0]);
  assert.deepEqual(at(19, 50)[0], [0, 1, 20, 0]);
  assert.deepEqual(
    at(9, 0).map((d) => d[1]),
    [1, 3, 7, 21],
  );
  assert.deepEqual(REMINDER_DAYS, [1, 3, 7, 21]);
});

test('folding counts octets, not characters', () => {
  const line = 'DESCRIPTION:' + 'ü'.repeat(80);
  const folded = fold(line);
  for (const part of folded.split('\r\n')) assert.ok(Buffer.byteLength(part) <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), line);
});
