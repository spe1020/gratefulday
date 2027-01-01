/**
 * Saves and deletions that not enough relays have yet, from the calendar page:
 * what it says, what each relay ends up with, and choosing a version after
 * another device changed the day too. Only the relays, the signer and
 * unrelated parts of the page are stubbed.
 */
import { type ReactNode, forwardRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';
import type { RelayMetadata } from '@/contexts/AppContext';
import { FakeRelays } from '@/test/fakeRelays';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const [A, B, C] = ['wss://a', 'wss://b', 'wss://c'];
const relays = new FakeRelays([A, B, C]);
const nostr = { ...relays.nostr, event: vi.fn() };
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
vi.mock('@/lib/relaySend', () => ({
  sendToRelay: (...args: Parameters<FakeRelays['send']>) => relays.send(...args),
}));
vi.mock('@unhead/react', () => ({ useHead: () => {} }));
const appContext = { config: { relayMetadata: { relays: [] as RelayMetadata['relays'], updatedAt: 0 } } };
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => appContext }));
let nextId = 0;
const signEvent = vi.fn(async (t: object) => ({ ...t, id: `signed-${++nextId}`, pubkey: ME, sig: 's' }));
const encrypt = async (_: string, text: string) => `CT:${text}`;
const decrypt = async (_: string, text: string) => text.slice(3);
const user = { pubkey: ME, method: 'extension', signer: { signEvent, nip44: { encrypt, decrypt } } };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
vi.mock('@/hooks/useNip44Support', () => ({ useNip44Support: () => ({ supported: true }), cacheNip44Support: vi.fn() }));
const settings = { celebratedMilestones: [], privacyDefault: true };
vi.mock('@/hooks/useAppSettings', () => ({ useAppSettings: () => ({ settings, updateSettings: vi.fn(), isLoading: false }) }));
const toast = vi.fn();
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/components/AutocompleteTextarea', () => ({
  AutocompleteTextarea: forwardRef<HTMLTextAreaElement, { value: string; onChange: (value: string) => void }>(
    ({ value, onChange }, ref) => (
      <textarea ref={ref} data-testid="editor" value={value} onChange={(e) => onChange(e.target.value)} />
    )
  ),
}));
vi.mock('@/components/auth/LoginArea', () => ({ LoginArea: () => null }));
vi.mock('@/components/auth/LoginDialog', () => ({ default: () => null }));
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('@/components/CommunitySection', () => ({ CommunitySection: () => null }));
vi.mock('@/components/GratitudeGiftModal', () => ({ GratitudeGiftModal: () => null }));
vi.mock('@/components/MilestoneCelebrationDialog', () => ({ MilestoneCelebrationDialog: () => null }));
vi.mock('@/components/StreakBadge', () => ({ StreakBadge: () => null }));
vi.mock('@/components/GratitudeVine', () => ({ GratitudeVine: () => null }));
vi.mock('@/components/TodayTeachingCard', () => ({ TodayTeachingCard: () => null }));
vi.mock('@/components/TodayHero', () => ({
  TodayHero: ({ day, onOpenDetail }: { day: object; onOpenDetail: (day: object) => void }) => (
    <button onClick={() => onOpenDetail(day)}>Open today</button>
  ),
}));

import Index from './Index';
import { DaySender } from '@/components/DaySender';
import { RelayListContext, type RelayListContextType } from '@/contexts/RelayListContext';
import { resetDayLocks } from '@/lib/dayLock';
import { resetDaySaves } from '@/lib/daySaves';
import { type ChangeKind, acceptDayChange, addDayChange, getDayRecord, resetDayOutbox } from '@/lib/dayOutbox';
import { relayKey } from '@/lib/dayRules';
import { ENCRYPTED_ALT, ENCRYPTED_TAG } from '@/lib/privacyUtils';

const TODAY = '2027-01-02';
const NOW = Date.parse(`${TODAY}T12:00:00`);
const T = NOW / 1000;
const SECRET = ['encrypted', 'nip44'];

function entry(id: string, d: string, created_at: number, text: string, isPrivate = false): NostrEvent {
  return {
    id, pubkey: ME, kind: 36669, created_at, sig: 's',
    content: isPrivate ? `CT:${text}` : text,
    tags: [['d', d], ['published_at', '1000'], ['day', '2'], ...(isPrivate ? [SECRET] : []), ['alt', `alt of ${id}`]],
  };
}
function deletion(id: string, d: string, created_at: number): NostrEvent {
  return { id, pubkey: ME, kind: 5, created_at, content: '', sig: 's', tags: [['a', `36669:${ME}:${d}`]] };
}
const putOn = (urls: string[], event: NostrEvent) => urls.forEach((url) => relays.put(url, event));

/** What each relay serves for a day, readable. */
const shown = (d: string) =>
  [A, B, C].map((url) => {
    const found = relays.stored[url]?.find((e) => e.kind === 36669 && e.tags[0][1] === d);
    return found && `${found.tags.some(([name]) => name === 'encrypted') ? 'private' : 'public'}: ${found.content.replace('CT:', '')}`;
  });

function openPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const list: RelayListContextType = {
    activePubkey: ME,
    status: 'resolved',
    waitForRelayList: async () => appContext.config.relayMetadata,
    isActive: (pubkey) => pubkey === ME,
    resolveRelayList: () => {},
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <RelayListContext.Provider value={list}>
        <DaySender />
        <MemoryRouter>{children}</MemoryRouter>
      </RelayListContext.Provider>
    </QueryClientProvider>
  );
  render(<Index />, { wrapper });
}
async function reload() {
  cleanup();
  resetDayLocks();
  resetDaySaves();
  openPage();
  await button('Open today');
}
/** An hour later, back online: every waiting day is tried again. */
async function later() {
  vi.setSystemTime(Date.now() + 3_600_000);
  await act(async () => void window.dispatchEvent(new Event('online')));
}
const line = () =>
  screen.getAllByRole('status', { hidden: true }).map((e) => e.textContent).find((text) => text) ?? null;
const button = (name: string | RegExp) => screen.findByRole('button', { name });
async function press(name: string | RegExp) {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name }));
}
const SAVE = /^save entry/i;
async function openToday() {
  await press('Open today');
  await button(/^visibility:/i); // the day has loaded
  await act(async () => {});
}
async function write(text: string) {
  const edit = screen.queryByRole('button', { name: 'Edit this moment' });
  if (edit) fireEvent.click(edit);
  fireEvent.change(await screen.findByTestId('editor'), { target: { value: text } });
}
async function setVisibility(value: 'Private' | 'Public') {
  const control = await button(/^visibility:/i);
  if (!control.getAttribute('aria-label')!.endsWith(value)) fireEvent.click(control);
}
async function save(text: string, visibility: 'Private' | 'Public') {
  await openToday();
  await write(text);
  await setVisibility(visibility);
  await press(SAVE);
}
async function remove() {
  await openToday();
  await press(/delete entry/i);
  await press(/request deletion/i);
}
const message = async () => {
  await waitFor(() => expect(toast).toHaveBeenCalled());
  expect(toast).toHaveBeenCalledTimes(1);
  return toast.mock.calls[0][0] as { title: string; description: string; variant?: string };
};

let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetDayOutbox();
  resetDayLocks();
  resetDaySaves();
  vi.clearAllMocks();
  quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  relays.modes = {};
  relays.stored = {};
  relays.sent = [];
  relays.reads = [];
  appContext.config.relayMetadata = { relays: [A, B, C].map((url) => ({ url, read: true, write: true })), updatedAt: 1 };
  window.scrollTo = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  quiet.mockRestore();
});

const KEEP_OPEN = "Keep this page open, or come back in this browser and we'll continue.";
type Act = () => Promise<void>;
const start = (isPrivate: boolean | null) =>
  isPrivate !== null && putOn([A, B, C], entry('base', TODAY, T - 1000, 'before', isPrivate));

describe('right after a save or deletion', () => {
  const ROWS: [string, boolean | null, Act, { only: [string, string]; unknown: string; confirmed: string; public: boolean }][] = [
    ['a new private day', null, () => save('mine', 'Private'), {
      only: ['Saved, still sending', "Only one relay has this so far. We'll keep trying to send it to more."],
      unknown: "We sent your reflection, but no relay has confirmed it yet. We'll keep trying.",
      confirmed: 'Private reflection saved 🔒', public: false,
    }],
    ['a private day edited', true, () => save('mine', 'Private'), {
      only: ['Saved, still sending', "Only one relay has this so far. We'll keep trying to send it to more."],
      unknown: "We sent your reflection, but no relay has confirmed it yet. We'll keep trying.",
      confirmed: 'Private reflection saved 🔒', public: false,
    }],
    ['made private', false, () => save('mine', 'Private'), {
      only: ['Saved as private, still sending', "Only one relay has this change so far, so the older public version may still be visible. We'll keep trying."],
      unknown: "We sent this change, but no relay has confirmed it yet, so the older public version may still be visible. We'll keep trying.",
      confirmed: 'Private reflection saved 🔒', public: true,
    }],
    ['a public day edited', false, () => save('mine', 'Public'), {
      only: ['Saved, still sending', "Only one relay has this so far, so others may still see the older version. We'll keep trying."],
      unknown: "We sent this change, but no relay has confirmed it yet, so the older public version may still be visible. We'll keep trying.",
      confirmed: 'Reflection saved! ✨', public: true,
    }],
    ['a public day deleted', false, remove, {
      only: ['Deletion requested, still sending', "Only one relay has this request so far, so the public version may still be visible. We'll keep trying."],
      unknown: "We sent the deletion request, but no relay has confirmed it yet, so the public version may still be visible. We'll keep trying.",
      confirmed: 'Deletion requested', public: true,
    }],
    ['a private day deleted', true, remove, {
      only: ['Deletion requested, still sending', "Only one relay has this request so far. We'll keep trying."],
      unknown: "We sent the deletion request, but no relay has confirmed it yet. We'll keep trying.",
      confirmed: 'Deletion requested', public: false,
    }],
  ];

  it.each(ROWS)('%s, and one relay has it', async (_name, before, change, text) => {
    start(before);
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await change();
    const [title, description] = text.only;
    expect(await message()).toEqual({ title, description });
    expect(line()).toBe(`January 2 is still being sent. ${KEEP_OPEN}${text.public ? ' An older public version may still be visible.' : ''}`);
  });

  it.each(ROWS)('%s, and no relay has answered', async (_name, before, change, text) => {
    start(before);
    relays.modes = { [A]: 'silent', [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await change();
    expect(await message()).toEqual({ title: 'Not confirmed yet', description: text.unknown });
    expect(line()).toBe(`January 2 isn't confirmed yet. We're still sending it. ${KEEP_OPEN}${text.public ? ' An older public version may still be visible.' : ''}`);
  });

  it.each(ROWS)('%s, and two relays have it: nothing new is said', async (_name, before, change, text) => {
    start(before);
    relays.modes = { [C]: 'refuses' };
    openPage();
    await change();
    expect((await message()).title).toBe(text.confirmed);
    await waitFor(() => expect(line()).toBeNull());
  });

  it.each(ROWS)('%s, and every relay refuses: nothing is kept', async (_name, before, change) => {
    start(before);
    relays.modes = { [A]: 'refuses', [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await change();
    expect((await message()).title).toMatch(/^Failed to/);
    expect(line()).toBeNull();
    expect(getDayRecord(ME, TODAY)?.changes ?? []).toEqual([]);
  });
});

describe('no relay to save to', () => {
  beforeEach(() => {
    start(false);
    appContext.config.relayMetadata.relays.forEach((relay) => { relay.write = false; });
  });

  it('a save: says so, keeps the writing, and works once there is one', async () => {
    openPage();
    await save('mine', 'Private');
    expect(await message()).toEqual({
      title: 'No relay to save to',
      description: 'Nothing was saved. Your Nostr relay list has no relay you can write to. Copy your notes, add one in another Nostr app, then reload this page.',
      variant: 'destructive',
    });
    expect(screen.getByTestId('editor')).toHaveValue('mine');
    expect(signEvent).not.toHaveBeenCalled();
    expect(relays.sent).toEqual([]);
    expect(line()).toBeNull();

    appContext.config.relayMetadata.relays.forEach((relay) => { relay.write = true; });
    await reload();
    await save('mine', 'Private');
    await waitFor(() => expect(shown(TODAY)).toEqual(Array(3).fill('private: mine')));
  });

  it('a deletion', async () => {
    openPage();
    await remove();
    expect(await message()).toEqual({
      title: 'No relay to send to',
      description: 'Nothing was deleted. Your Nostr relay list has no relay you can write to. Add one in another Nostr app, then reload this page.',
      variant: 'destructive',
    });
    expect(relays.sent).toEqual([]);
    expect(shown(TODAY)).toEqual(Array(3).fill('public: before'));
  });
});

describe('Share to Nostr', () => {
  const share = async () => {
    await openToday();
    await write('mine');
    await setVisibility('Public');
    await press(/share to nostr/i);
  };

  it("doesn't post the public note when no relay has confirmed the save", async () => {
    relays.modes = { [A]: 'silent', [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await share();
    expect(await message()).toEqual({
      title: 'Not confirmed yet',
      description: "We haven't shared this, because no relay has confirmed your reflection yet. We'll keep trying to save it. To share it, press Share to Nostr again in a few minutes.",
    });
    relays.modes = {};
    await later();
    await waitFor(() => expect(line()).toBeNull());
    await reload();
    await later();
    expect(nostr.event).not.toHaveBeenCalled();
  });

  it('posts it when one relay has the save', async () => {
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await share();
    expect((await message()).title).toBe('Shared to Nostr! 🌟');
    expect(nostr.event).toHaveBeenCalledTimes(1);
    expect(line()).toContain('January 2 is still being sent.');
  });
});

describe('a public save waits, and then too few relays answer to change it', () => {
  it.each<[string, 'Private' | 'Public' | 'deletion', boolean]>([
    ['making it private', 'Private', false],
    ['deleting it', 'deletion', false],
    ['saving it again as public', 'Public', true],
  ])('%s fails: does the older text still go out?', async (_name, change, goesOut) => {
    start(false);
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await save('secret words', 'Public');
    await message();
    toast.mockClear();
    relays.modes = { [B]: 'down', [C]: 'down' };
    if (change === 'deletion') {
      await press(/delete entry/i);
      await press(/request deletion/i);
    } else {
      await write('newer words');
      await setVisibility(change);
      await press(SAVE);
    }
    expect((await message()).title).toBe(change === 'deletion' ? "Couldn't delete right now" : "Couldn't save right now");
    expect(getDayRecord(ME, TODAY)).toMatchObject({ changes: [{ state: goesOut ? 'sending' : 'held' }] });
    expect(getDayRecord(ME, TODAY)!.starting).toBeUndefined();
    relays.modes = {};
    relays.sent = [];
    await later();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
    const other = goesOut ? 'public: secret words' : 'public: before';
    expect(shown(TODAY)).toEqual(['public: secret words', other, other]);
  });
});

describe('while it waits', () => {
  it('goes on after a reload, and the line goes away by itself', async () => {
    start(false);
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await save('mine', 'Private');
    await message();
    expect(shown(TODAY)).toEqual(['private: mine', 'public: before', 'public: before']);
    await reload();
    await waitFor(() => expect(line()).toContain('January 2 is still being sent.'));
    relays.modes = {};
    await later();
    await waitFor(() => expect(line()).toBeNull());
    expect(shown(TODAY)).toEqual(Array(3).fill('private: mine'));
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('a save, then a deletion: only the deletion is sent from then on', async () => {
    start(false);
    relays.modes = { [B]: 'refuses', [C]: 'refuses' };
    openPage();
    await save('mine', 'Public');
    await message();
    toast.mockClear();
    await press(/delete entry/i);
    await press(/request deletion/i);
    expect((await message()).title).toBe('Deletion requested, still sending');
    expect(getDayRecord(ME, TODAY)!.changes.map(({ kind }) => kind)).toEqual(['deletion']);
    relays.modes = {};
    await later();
    await waitFor(() => expect(line()).toBeNull());
    expect(shown(TODAY)).toEqual([undefined, undefined, undefined]);
  });

  it("another account's days aren't shown", async () => {
    addDayChange(OTHER, TODAY, {
      event: { ...entry('hers', TODAY, T, 'hers'), pubkey: OTHER }, kind: 'public', base: null, known: [], basePublic: false,
    });
    openPage();
    await button('Open today');
    expect(line()).toBeNull();
  });
});

it('another device changes the day while someone is writing: the writing stays, and nothing replaces either version', async () => {
  start(false);
  relays.modes = { [B]: 'refuses', [C]: 'refuses' };
  openPage();
  await save('mine', 'Public');
  await message();
  toast.mockClear();
  relays.modes = {};
  relays.sent = [];
  await write('mine, and more');
  putOn([C], entry('theirs', TODAY, T - 500, 'their words'));
  await later();
  await waitFor(() => expect(line()).toContain('January 2 changed on another device.'));
  expect(screen.getByTestId('editor')).toHaveValue('mine, and more');
  expect(screen.queryByRole('button', { name: /delete entry/i })).toBeNull();
  await press(SAVE);
  expect((await message()).title).toBe('This day changed on another device');
  expect(screen.getByTestId('editor')).toHaveValue('mine, and more');
  expect(relays.sent).toEqual([]);
});

describe.each([['today', TODAY, 'January 2'], ['a past day', '2027-01-01', 'January 1'], ['a day from last year', '2026-12-20', 'December 20, 2026']])(
  'another device changed it too: %s',
  (_name, d, label) => {
    const MINE = T - 100;
    const THEIRS = T - 200;

    /** Our change is on relay A only, and another device's is on B and C. */
    async function stop(kind: ChangeKind, theirs: NostrEvent, { wasPrivate = false } = {}) {
      const base = entry('base', d, T - 1000, 'before', wasPrivate);
      const mine = kind === 'deletion' ? deletion('mine', d, MINE) : entry('mine', d, MINE, 'my words', kind === 'private');
      putOn([A, B, C], base);
      putOn([B, C], theirs);
      putOn([A], mine);
      addDayChange(ME, d, { event: mine, kind, base: { id: 'base', created_at: T - 1000 }, known: ['base'], basePublic: !wasPrivate });
      acceptDayChange(ME, d, 'mine', relayKey(A), () => false);
      openPage();
      await later();
      await waitFor(() => expect(line()).toContain('on another device.'));
      expect(relays.sent).toEqual([]);
    }
    const edited = () => entry('theirs', d, THEIRS, 'their words');
    const deleted = () => deletion('theirs', d, THEIRS);
    const LATEST = 'Latest version';
    const YOURS = 'Your version, kept in this browser';

    const CHANGED = `${label} changed on another device.`;
    const DELETED = `${label} was deleted on another device.`;
    const gone = undefined;
    const ROWS: [string, ChangeKind, () => NostrEvent, string, string, string[], Record<string, string | undefined>][] = [
      ['a save', 'public', edited,
        `${CHANGED} We stopped sending your version so you can choose which one to keep.`,
        'Choose which version to keep. The other one will be replaced.', [LATEST, YOURS],
        { 'Keep latest version': 'public: their words', 'Use my version': 'public: my words' }],
      ['a switch to private', 'private', edited,
        `${CHANGED} We stopped sending your private version, so a public version may still be visible.`,
        'Choose which version to keep. It will be saved as private. A public version may still be visible until then, and some relays may keep a copy.', [LATEST, YOURS],
        { 'Keep latest, as private': 'private: their words', 'Use mine, as private': 'private: my words' }],
      ['a deletion', 'deletion', edited,
        `${CHANGED} We stopped the deletion, so a public version may still be visible.`,
        'You deleted this day, but it was changed on another device. A public version may still be visible.', [LATEST],
        { 'Delete this day': gone, 'Keep latest version': 'public: their words' }],
      ['a save, deleted there', 'public', deleted,
        `${DELETED} We stopped sending your version.`,
        'This day was deleted on another device. You can save your version again or leave the day deleted.', [YOURS],
        { 'Save my version': 'public: my words', 'Leave it deleted': gone }],
      ['a switch to private, deleted there', 'private', deleted,
        `${DELETED} We stopped sending your private version. An older public version may still be visible.`,
        'This day was deleted on another device. You can save your version again or leave the day deleted. An older public version may still be visible.', [YOURS],
        { 'Save mine, as private': 'private: my words', 'Leave it deleted': gone }],
    ];
    const CASES = ROWS.flatMap((row) => Object.entries(row[6]).map(([name, result]) => [`${row[0]}: ${name}`, row, name, result] as const));

    it.each(CASES)('%s', async (_case, [, kind, theirs, notice, text, versions, choices], name, result) => {
      await stop(kind, theirs());
      const open = kind === 'deletion' ? 'Review' : 'Choose a version';
      expect(line()).toBe(notice + open);
      await press(open);

      const dialog = await screen.findByRole('dialog');
      expect(await within(dialog).findByText(text)).toBeInTheDocument();
      await waitFor(() => expect(within(dialog).queryByText('Decrypting…')).toBeNull());
      expect(within(dialog).getAllByRole('region').map((e) => e.getAttribute('aria-label'))).toEqual(versions);
      for (const title of versions) {
        expect(within(dialog).getByRole('region', { name: title })).toHaveTextContent(title === LATEST ? 'their words' : 'my words');
      }
      expect(within(dialog).queryByRole('button', { name: /delete entry|save entry|share/i })).toBeNull();
      for (const choice of Object.keys(choices)) expect(within(dialog).getByRole('button', { name: choice })).toBeEnabled();

      await press(name);
      // Every relay, so every other device, ends up with the choice, whatever
      // it had before, because it is dated after both.
      await waitFor(() => expect(shown(d)).toEqual([result, result, result]));
      await waitFor(() => expect(line()).toBeNull());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const made = signEvent.mock.calls.map(([e]) => e as NostrEvent);
      expect(made).toHaveLength(1);
      expect(made[0].created_at).toBeGreaterThan(MINE);
      expect(new Set(relays.sent.map(({ id }) => id)).size).toBe(1);
      if (name === 'Keep latest version') expect(made[0]).toMatchObject({ content: 'their words', tags: theirs().tags });

      // And it stays that way.
      await reload();
      await later();
      expect(shown(d)).toEqual([result, result, result]);
      expect(line()).toBeNull();
    });

    describe('the day was private before', () => {
      const PRIVATE_TEXT = 'Choose which version to keep. It will be saved as private. A public version may still be visible until then, and some relays may keep a copy.';
      const SAVE_TEXT = 'Choose which version to keep. The other one will be replaced.';
      const REVIEW = 'You deleted this day, but it was changed on another device.';
      const secret = () => entry('theirs', d, THEIRS, 'their words', true);

      it.each<[string, ChangeKind, () => NostrEvent, string, string, string, string | undefined]>([
        ['a private save, private there too: no public warning', 'private', secret,
          'We stopped sending your version so you can choose which one to keep.', SAVE_TEXT, 'Use mine, as private', 'private: my words'],
        ['and the other way round', 'private', secret,
          'We stopped sending your version so you can choose which one to keep.', SAVE_TEXT, 'Keep latest, as private', 'private: their words'],
        ['a private save, public there: a warning', 'private', edited,
          'We stopped sending your private version, so a public version may still be visible.', PRIVATE_TEXT, 'Use mine, as private', 'private: my words'],
        ['a deletion, private there too: no public warning', 'deletion', secret,
          'We stopped the deletion.', REVIEW, 'Delete this day', gone],
        ['a deletion, public there: a warning', 'deletion', edited,
          'We stopped the deletion, so a public version may still be visible.', `${REVIEW} A public version may still be visible.`, 'Delete this day', gone],
      ])('%s', async (_case, kind, theirs, notice, text, name, result) => {
        await stop(kind, theirs(), { wasPrivate: true });
        const open = kind === 'deletion' ? 'Review' : 'Choose a version';
        expect(line()).toBe(`${CHANGED} ${notice}${open}`);
        await press(open);
        expect(await within(await screen.findByRole('dialog')).findByText(text)).toBeInTheDocument();
        await press(name);
        await waitFor(() => expect(shown(d)).toEqual([result, result, result]));
      });

      it('a private save, deleted there: no public warning', async () => {
        await stop('private', deleted(), { wasPrivate: true });
        expect(line()).toBe(`${DELETED} We stopped sending your version.Choose a version`);
        await press('Choose a version');
        expect(await screen.findByText('This day was deleted on another device. You can save your version again or leave the day deleted.')).toBeInTheDocument();
      });
    });

    it('a public version kept as private leaves nothing readable, in the usual format', async () => {
      const theirs = edited();
      theirs.tags.push(['client', 'gratefulday.space'], ['t', 'their words']);
      await stop('private', theirs);
      await press('Choose a version');
      await press('Keep latest, as private');
      await waitFor(() => expect(signEvent).toHaveBeenCalledTimes(1));
      expect(signEvent.mock.calls[0][0]).toEqual({
        kind: 36669,
        content: 'CT:their words',
        created_at: expect.any(Number),
        tags: [['d', d], ['published_at', '1000'], ['day', '2'], ['client', 'gratefulday.space'], [...ENCRYPTED_TAG], ['alt', ENCRYPTED_ALT]],
      });
    });

    it.each([
      ['Keep latest version', 'public', false], ['Keep latest version', 'public', true],
      ['Use my version', 'public', false], ['Use mine, as private', 'private', true],
    ] as const)('%s signs that version again, with only a new date: ours %s, theirs private: %s', async (name, kind, isPrivate) => {
      const theirs = entry('theirs', d, THEIRS, 'their words', isPrivate);
      await stop(kind, theirs);
      const version = name === 'Keep latest version' ? theirs : getDayRecord(ME, d)!.changes[0].event;
      await press('Choose a version');
      await button(name);
      vi.stubGlobal('location', { protocol: 'https:', hostname: 'gratefulday.space' }); // where a client tag is added
      await press(name);
      await waitFor(() => expect(signEvent).toHaveBeenCalledTimes(1));
      vi.unstubAllGlobals();
      const signed = signEvent.mock.calls[0][0] as NostrEvent;
      expect(signed).toEqual({ kind: 36669, content: version.content, tags: version.tags, created_at: expect.any(Number) });
      expect(signed.created_at).toBeGreaterThan(MINE);
    });

    it('closing without choosing changes nothing', async () => {
      await stop('public', edited());
      await press('Choose a version');
      await screen.findByText(/^Choose which version/);
      fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
      await later();
      await reload();
      await waitFor(() => expect(line()).toContain(CHANGED));
      expect(relays.sent).toEqual([]);
    });

    it('says when using my version makes a private day public', async () => {
      await stop('public', entry('theirs', d, THEIRS, 'their words', true));
      await press('Choose a version');
      await press('Use my version (public)');
      await waitFor(() => expect(shown(d)).toEqual(Array(3).fill('public: my words')));
    });

    it("keeping the latest version keeps it private when it is", async () => {
      const theirs = entry('theirs', d, THEIRS, 'their words', true);
      await stop('public', theirs);
      await press('Choose a version');
      await press('Keep latest version');
      await waitFor(() => expect(shown(d)).toEqual(Array(3).fill('private: their words')));
      expect(signEvent.mock.calls[0][0]).toMatchObject({ content: theirs.content, tags: theirs.tags });
    });

    it('a choice no relay takes leaves everything as it was', async () => {
      await stop('public', edited());
      await press('Choose a version');
      await screen.findByText(/^Choose which version/);
      relays.modes = { [A]: 'refuses', [B]: 'refuses', [C]: 'refuses' };
      await press('Use my version');
      expect((await message()).title).toBe('Failed to save');
      expect(line()).toContain(CHANGED);
      expect(shown(d)).toEqual(['public: my words', 'public: their words', 'public: their words']);
    });

    it('a newer change while choosing stops the choice', async () => {
      await stop('public', edited());
      await press('Choose a version');
      await screen.findByText(/^Choose which version/);
      putOn([B, C], entry('newest', d, T - 50, 'their newest words'));
      await press('Keep latest version');
      expect((await message()).title).toBe('This day changed on another device');
      expect(relays.sent).toEqual([]);
    });

    it('a deletion, then the other device deletes it too: it goes on without asking', async () => {
      await stop('deletion', edited());
      putOn([B, C], deletion('their deletion', d, THEIRS + 50));
      await press('Review');
      await waitFor(() => expect(line()).toBeNull());
      expect(screen.queryByRole('button', { name: 'Delete this day' })).toBeNull();
      expect(shown(d)).toEqual([gone, gone, gone]);
      expect(relays.sent.map(({ id }) => id)).toEqual(['mine', 'mine']);
      expect(toast).not.toHaveBeenCalled();
    });

    it("the same when the day can't be loaded: the button works", async () => {
      await stop('deletion', edited());
      putOn([B, C], deletion('their deletion', d, THEIRS + 50));
      vi.spyOn(nostr, 'query').mockRejectedValue(new Error('offline'));
      await press('Review');
      await press('Delete this day');
      expect((await message()).title).toBe('Deletion requested');
      vi.mocked(nostr.query).mockRestore();
      expect(shown(d)).toEqual([gone, gone, gone]);
      expect(relays.stored[A].at(-1)!.tags).toContainEqual(['e', 'theirs']);
    });

    it.each(['my words', 'their words'])('nothing can be chosen until both versions are readable, or decrypting failed: %s last', async (last) => {
      const answers: ((text: string) => void)[] = [];
      let fail = () => {};
      vi.spyOn(user.signer.nip44, 'decrypt').mockImplementation((_, text) =>
        text.includes(last)
          ? new Promise((_resolve, reject) => { fail = () => reject(new Error('no')); })
          : new Promise((resolve) => answers.push(resolve))
      );
      await stop('private', entry('theirs', d, THEIRS, 'their words', true), { wasPrivate: true });
      await press('Choose a version');
      const buttons = async () => [await button('Keep latest, as private'), await button('Use mine, as private')];
      for (const each of await buttons()) expect(each).toBeDisabled();
      await waitFor(() => expect(answers.length).toBeGreaterThan(0));
      await act(async () => answers.forEach((answer) => answer('first words')));
      for (const each of await buttons()) expect(each).toBeDisabled();
      await act(async () => fail());
      for (const each of await buttons()) expect(each).toBeEnabled();
      vi.mocked(user.signer.nip44.decrypt).mockRestore();
    });

    it('deleted on both: nothing to choose', async () => {
      putOn([A, B, C], entry('base', d, T - 1000, 'before'));
      putOn([B], deleted());
      const mine = deletion('mine', d, MINE);
      addDayChange(ME, d, { event: mine, kind: 'deletion', base: { id: 'base', created_at: T - 1000 }, known: ['base'], basePublic: true });
      openPage();
      await later();
      await waitFor(() => expect(shown(d)).toEqual([gone, gone, gone]));
      await waitFor(() => expect(line()).toBeNull());
    });
  }
);
