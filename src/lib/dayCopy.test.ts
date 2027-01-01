/** The lines for several days; single days are tested on the calendar page. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { logOutNotice, stillSendingNotice } from './dayCopy';
import { acceptDayChange, addDayChange, getDayRecords, resetDayOutbox } from './dayOutbox';

const ME = 'a'.repeat(64);
const KEEP = "Keep this page open, or come back in this browser and we'll continue.";
function wait(d: string, { confirmed = false, basePublic = false } = {}) {
  const event = { id: d, pubkey: ME, kind: 36669, created_at: 1, content: 'x', sig: 's', tags: [['d', d]] };
  addDayChange(ME, d, { event, kind: 'private', base: null, known: [], basePublic });
  if (confirmed) acceptDayChange(ME, d, d, 'wss://a', () => false);
}
const line = () => {
  const notice = stillSendingNotice(getDayRecords(ME));
  return notice && `${notice.lead} ${notice.text}`;
};
beforeEach(() => {
  localStorage.clear();
  resetDayOutbox();
});
afterEach(() => vi.restoreAllMocks());

it('nothing waiting: no line', () => {
  expect(line()).toBeNull();
  expect(logOutNotice([])).toBeNull();
});

it('several days', () => {
  wait('2026-06-13', { confirmed: true });
  wait('2026-06-14', { confirmed: true });
  expect(line()).toBe(`2 days are still being sent. ${KEEP}`);
  wait('2026-06-15');
  expect(line()).toBe(`3 days are still being sent. 1 of them isn't confirmed yet. ${KEEP}`);
  wait('2026-06-16', { basePublic: true });
  expect(line()).toBe(`4 days are still being sent. 2 of them aren't confirmed yet. ${KEEP} Older public versions may still be visible.`);
});

it('several days, none confirmed', () => {
  wait('2026-06-13');
  wait('2026-06-14');
  expect(line()).toBe(`2 days aren't confirmed yet. We're still sending them. ${KEEP}`);
});

it("when the browser can't store it", () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  wait('2026-06-13', { confirmed: true });
  expect(line()).toMatch(/still being sent\. Keep this page open until this message goes away\.$/);
  expect(logOutNotice(getDayRecords(ME))).toBe("1 day is still being sent. If you log out now, sending stops and won't continue.");
});
