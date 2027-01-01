/**
 * A save that finishes after its window closed, through the real window, check,
 * publish and delete hooks and an in-memory relay. The save may only affect the
 * day and account it belongs to, and its text must never end up in a window
 * whose visibility was chosen for something else.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { forwardRef, useState } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import type { DayInfo } from '@/lib/gratitudeUtils';

const ME = 'a'.repeat(64);
const D = '2026-06-13';
const NOW = 1_781_350_000;

const RELAYS = ['wss://a', 'wss://b', 'wss://c'];
const deadRelays = new Set<string>();
let stored: NostrEvent[] = [];
const sent: NostrEvent[] = [];

const dOf = (e: {tags: string[][]}) => e.tags.find(([n]) => n === 'd')?.[1];
function current(d = D): NostrEvent | undefined {
  return stored.filter((e) => e.kind === 36669 && dOf(e) === d).sort((a, b) => b.created_at - a.created_at)[0];
}
function serve(filters: NostrFilter[]): NostrEvent[] {
  return filters.flatMap((f) => f.kinds?.includes(36669) ? (f['#d'] ?? []).flatMap((d) => current(d) ?? []) : []);
}

const nostr = {
  query: async (filters: NostrFilter[]) => serve(filters),
  async *req(filters: NostrFilter[], opts?: { relays?: string[] }) {
    if (deadRelays.has(opts!.relays![0])) throw new Error('relay down');
    for (const event of serve(filters)) yield ['EVENT', 'sub', event] as const;
    yield ['EOSE', 'sub'] as const;
  },
  event: async (event: NostrEvent) => {
    sent.push(event);
    stored.push(event);
  },
};
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
// Journal saves and deletions go to each relay over its own connection.
vi.mock('@/lib/relaySend', () => ({
  sendToRelay: async (url: string, event: NostrEvent) => {
    if (url === RELAYS[0]) await nostr.event(event);
    return { status: 'accepted' };
  },
}));
vi.mock('@/hooks/useAppContext', () => ({
  useAppContext: () => ({
    config: { relayMetadata: { relays: RELAYS.map((url) => ({ url, read: true, write: true })), updatedAt: 0 } },
  }),
}));

let nextId = 0;
const signEvent = vi.fn(async (t: object) => ({ ...t, id: `signed-${++nextId}`, pubkey: ME, sig: 'sig' }));
const encrypt = vi.fn(async (_: string, t: string) => `CT:${t}`);
const decrypt = vi.fn(async (_: string, t: string) => t.slice(3));
const user = { pubkey: ME, method: 'extension', signer: { signEvent, nip44: { encrypt, decrypt } } };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
const nip44 = { supported: false };
vi.mock('@/hooks/useNip44Support', () => ({ useNip44Support: () => nip44, cacheNip44Support: vi.fn() }));
const settings: { privacyDefault?: boolean; celebratedMilestones: number[] } = { celebratedMilestones: [] };
const updateSettings = (p: object) => { Object.assign(settings, p); };
vi.mock('@/hooks/useAppSettings', () => ({ useAppSettings: () => ({ settings, updateSettings, isLoading: false }) }));
const toast = vi.fn();
vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast }) }));
vi.mock('./AutocompleteTextarea', () => ({
  AutocompleteTextarea: forwardRef<HTMLTextAreaElement, { value: string; onChange: (value: string) => void }>(
    ({ value, onChange }, ref) => (
      <textarea ref={ref} data-testid="editor" value={value} onChange={(e) => onChange(e.target.value)} />
    )
  ),
}));
vi.mock('./auth/LoginDialog', () => ({ default: () => null }));

import { DayDetailDialog } from './DayDetailDialog';
import { resetDayLocks } from '@/lib/dayLock';
import { addEntryTombstone } from '@/lib/entryTombstones';
import { SignerTimeoutError } from '@/hooks/useNostrPublish';
import { forgetOtherAccounts, resetDaySaves, startDaySave } from '@/lib/daySaves';

const DAY: DayInfo = {
  dayOfYear: 164,
  date: new Date('2026-06-13T12:00:00'),
  dateString: D,
  isToday: true,
  isFuture: false,
  isPast: false,
  isUnlocked: true,
};

function entry(id: string, created_at: number, content = 'morning walk', dateString = D): NostrEvent {
  return {
    id, pubkey: ME, kind: 36669, created_at, content, sig: 's',
    tags: [['d', dateString], ['published_at', '1700000000'], ['day', '164']],
  };
}

let client: QueryClient;
let setDay: (day: DayInfo) => void;
let setOpen: (open: boolean) => void;
function Harness() {
  const [open, setOpenState] = useState(true);
  const [day, setDayState] = useState(DAY);
  setOpen = setOpenState;
  setDay = setDayState;
  return <DayDetailDialog day={day} open={open} onOpenChange={setOpenState} />;
}
function open() {
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
}

async function write(text: string) {
  await screen.findByTestId('editor');
  await act(async () => {}); // the editor is seeded just after the day loads
  fireEvent.change(await screen.findByTestId('editor'), { target: { value: text } });
}
async function edit(text: string) {
  fireEvent.click(await screen.findByRole('button', { name: /edit this moment/i }));
  await write(text);
}
/** Waits until the day has loaded: Save and Share are disabled before that. */
async function press(name: RegExp) {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name }));
}
const toasted = (title: RegExp) =>
  waitFor(() => {
    const call = toast.mock.calls.find(([t]) => title.test(t.title));
    expect(call, `toasts: ${JSON.stringify(toast.mock.calls)}`).toBeTruthy();
    return call![0] as { title: string; description: string };
  });
beforeEach(() => {
  localStorage.clear();
  resetDaySaves();
  resetDayLocks();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  // The whole clock, not only Date.now(): what the page says depends on the year.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  stored = [];
  sent.length = 0;
  deadRelays.clear();
  nip44.supported = true;
  delete settings.privacyDefault;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});


const NEXT: DayInfo = { ...DAY, dayOfYear: 165, dateString: '2026-06-14', date: new Date('2026-06-14T12:00:00') };

const visibility = () => screen.getByRole('button', { name: /^visibility:/i });
const expectVisibility = (value: 'Private' | 'Public') =>
  expect(visibility()).toHaveAttribute('aria-label', `Visibility: ${value}`);
const choose = async (value: 'Private' | 'Public') => {
  await screen.findByRole('button', { name: /^visibility:/i });
  if (!visibility().getAttribute('aria-label')!.endsWith(value)) fireEvent.click(visibility());
  expectVisibility(value);
};
const close = () => act(() => setOpen(false));
const reopen = () => act(() => setOpen(true));
const openOther = (day: DayInfo) => {
  close();
  act(() => { setDay(day); setOpen(true); });
};
const editors = () => screen.queryAllByTestId('editor').map((e) => (e as HTMLTextAreaElement).value);
const addNote = async (text: string) => {
  fireEvent.click(await screen.findByRole('button', { name: /add another/i }));
  fireEvent.change(screen.getAllByTestId('editor').at(-1)!, { target: { value: text } });
};
const removeNote = (index: number) =>
  fireEvent.click(screen.getAllByRole('button', { name: /remove this moment/i }).at(index)!);
/** The day's writing on screen, in order: saved cards, then boxes as [text]. */
const onScreen = () =>
  [...document.querySelectorAll<HTMLElement>('p.whitespace-pre-wrap, [data-testid=editor]')].map((e) =>
    e instanceof HTMLTextAreaElement ? `[${e.value}]` : e.textContent
  );
/** Another device saves the day, and this page hears about it. */
const savedElsewhere = async (event: NostrEvent) => {
  stored.push(event);
  await act(() => client.invalidateQueries({ queryKey: ['gratitude-entry', ME, D] }));
};
/** Press Save with the signature held back. Returns how to answer it. */
async function startSave(button = /save entry/i) {
  let settle!: (error?: Error) => void;
  const answer = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  const before = signEvent.mock.calls.length;
  signEvent.mockImplementationOnce(async (t: object) => {
    await answer;
    return { ...t, id: `signed-${++nextId}`, pubkey: ME, sig: 'sig' };
  });
  await press(button);
  await waitFor(() => expect(signEvent).toHaveBeenCalledTimes(before + 1));
  const finish = async (error?: Error) => {
    await act(async () => settle(error));
    await act(async () => {});
  };
  return { succeed: () => finish(), fail: (error = new SignerTimeoutError()) => finish(error) };
}
const lastToast = () => toast.mock.calls.at(-1)![0] as { title: string; description: string; variant?: string };
const LATE_TITLE = "Your writing for Saturday, June 13 wasn't saved";
const STILL_SAVING = /still saving what you wrote earlier/i;
const saved = (d = D) => sent.filter((e) => e.kind === 36669 && dOf(e) === d).map((e) => e.content);

describe('reopening a day while its save is still running', () => {
  it('a Public day being saved as Private reopens as Private, and stays Private', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('my secret');
    await choose('Private');
    const signer = await startSave();
    close();
    reopen();
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    expect(screen.getByRole('status')).toHaveTextContent(STILL_SAVING);

    await signer.succeed();
    expect(screen.getByText('my secret')).toBeVisible();
    expectVisibility('Private');
    expect(screen.queryByText(STILL_SAVING)).not.toBeInTheDocument();
    await press(/save entry/i);
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()).toEqual(['CT:my secret', 'CT:my secret']);
  });

  it('a second save cannot start until the first has finished, even from another page', async () => {
    let view = open();
    await write('one');
    const signer = await startSave();
    expect(screen.getByRole('button', { name: /saving entry/i })).toBeDisabled();
    close();
    reopen();
    expect(screen.getByRole('button', { name: /saving entry/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^saving\.\.\./i })).toBeDisabled();
    view.unmount();
    view = open();
    expect(editors()).toEqual(['one']);
    expect(screen.getByRole('button', { name: /saving entry/i })).toBeDisabled();
    await signer.succeed();
    expect(screen.getByRole('button', { name: /save entry/i })).toBeEnabled();
    expect(saved()).toEqual(['CT:one']);
  });

  it('what is typed after reopening stays a draft, and goes out with the next save', async () => {
    open();
    await write('one');
    const signer = await startSave();
    close();
    reopen();
    await addNote('two');
    await signer.succeed();
    expect(screen.getByText('one')).toBeVisible();
    expect(editors()).toEqual(['two']);
    await press(/save entry/i);
    await waitFor(() => expect(saved()).toEqual(['CT:one', 'CT:one\n\ntwo']));
  });

  it('so is a change to the text being saved', async () => {
    open();
    await write('one');
    const signer = await startSave();
    close();
    reopen();
    fireEvent.change(screen.getByTestId('editor'), { target: { value: 'one, reworded' } });
    await signer.succeed();
    expect(editors()).toEqual(['one, reworded']);
  });

  it('and typing while the window was never closed', async () => {
    open();
    await write('one');
    const signer = await startSave();
    await addNote('two');
    await signer.succeed();
    expect(screen.getByText('one')).toBeVisible();
    expect(editors()).toEqual(['two']);
  });

  it.each(['succeed', 'fail'] as const)('typing after the save started is kept when the window closes again: %s', async (end) => {
    open();
    await write('one');
    const signer = await startSave();
    await addNote('two');
    close();
    await signer[end]();
    reopen();
    expect(editors()).toEqual(end === 'succeed' ? ['two'] : ['one', 'two']);
    if (end === 'succeed') expect(screen.getByText('one')).toBeVisible();
    await press(/save entry/i);
    await waitFor(() => expect(saved().at(-1)).toBe('CT:one\n\ntwo'));
  });

  it('a version from another device that loads meanwhile never replaces the text', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('my words');
    const signer = await startSave();
    stored.push(entry('phone', NOW - 10, 'from the phone'));
    await act(() => client.refetchQueries({ queryKey: ['gratitude-entry', ME, D] }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20))); // until it's on screen
    expect(editors()).toEqual(['my words']);
    close();
    await signer.fail();
    reopen();
    await act(async () => {});
    expect(editors()).toEqual(['my words']);
    // It was written without seeing the phone's version, so it can't replace it.
    await press(/save entry/i);
    await toasted(/changed on another device/i);
    expect(sent).toEqual([]);
  });

  it('nor does the old version, when the signer unlocks it after the save', async () => {
    stored = [{ ...entry('base', NOW - 1000, 'CT:old'), tags: [...entry('x', 0).tags, ['encrypted', 'nip44']] }];
    const view = open();
    await edit('new');
    const signer = await startSave();
    close();
    view.unmount();
    client.removeQueries({ queryKey: ['decrypted-entry'] });
    let unlock!: () => void;
    const locked = new Promise<void>((resolve) => (unlock = resolve));
    decrypt.mockImplementationOnce(async (_, text) => { await locked; return text.slice(3); });
    open();
    await signer.succeed();
    await act(async () => unlock());
    expect(await screen.findByText('new')).toBeVisible();
    expect(screen.queryByText('old')).not.toBeInTheDocument();
  });

  it('only a tap makes it Public', async () => {
    open();
    await write('one');
    const signer = await startSave();
    close();
    reopen();
    await choose('Public');
    await signer.succeed();
    expectVisibility('Public');
  });
});

describe('text taken out of the window while its save is running', () => {
  /** A Public day with three moments, being saved. */
  const saveThree = async () => {
    open();
    await write('one');
    await choose('Public');
    await addNote('two');
    await addNote('three');
    return startSave();
  };

  it.each(['stays open', 'is reopened'])('a removed moment comes back as saved, in its place: the window %s', async (how) => {
    const signer = await saveThree();
    if (how === 'is reopened') {
      close();
      reopen();
    }
    removeNote(1);
    expect(editors()).toEqual(['one', 'three']);
    await signer.succeed();
    expect(saved()).toEqual(['one\n\ntwo\n\nthree']);
    expect(onScreen()).toEqual(['one', 'two', 'three']);
  });

  it('so does one removed before the window closed and the day was reopened', async () => {
    const signer = await saveThree();
    close();
    reopen();
    removeNote(0);
    close();
    reopen();
    expect(editors()).toEqual(['two', 'three']);
    await signer.succeed();
    expect(onScreen()).toEqual(['one', 'two', 'three']);
  });

  it('and one of two that read the same', async () => {
    open();
    await write('same');
    await addNote('same');
    const signer = await startSave();
    removeNote(0);
    await signer.succeed();
    expect(onScreen()).toEqual(['same', 'same']);
  });

  it('an emptied one comes back too, and the box stays to write in', async () => {
    const signer = await saveThree();
    fireEvent.change(screen.getAllByTestId('editor')[1], { target: { value: '' } });
    await signer.succeed();
    expect(onScreen()).toEqual(['one', 'two', '[]', 'three']);
  });

  it('a reworded one stays a draft, next to a removed one', async () => {
    const signer = await saveThree();
    fireEvent.change(screen.getAllByTestId('editor')[0], { target: { value: 'one, reworded' } });
    removeNote(1);
    await addNote('four');
    await signer.succeed();
    expect(onScreen()).toEqual(['[one, reworded]', 'two', 'three', '[four]']);
  });

  it('when the window closes first, reopening shows everything that was saved', async () => {
    const signer = await saveThree();
    removeNote(1);
    await addNote('four');
    close();
    await signer.succeed();
    reopen();
    await act(async () => {});
    expect(onScreen()).toEqual(['one', 'two', 'three', '[four]']);
  });

  it('after a failed save it stays gone: nothing was sent', async () => {
    const signer = await saveThree();
    removeNote(1);
    await signer.fail();
    expect(onScreen()).toEqual(['[one]', '[three]']);
  });
});

describe('once nothing in the window is unsaved any more, reopening shows the day as it is on relays', () => {
  /** 'morning walk' is saved; adding 'second' failed, and the day is open again. */
  const failSecond = async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await addNote('second');
    const signer = await startSave();
    close();
    await signer.fail();
    reopen();
    expect(onScreen()).toEqual(['morning walk', '[second]']);
  };

  it('after the moment that failed to save is removed', async () => {
    await failSecond();
    removeNote(0);
    close();
    await savedElsewhere(entry('phone', NOW - 10, 'from the phone'));
    reopen();
    expect(await screen.findByText('from the phone')).toBeVisible();
    expect(onScreen()).toEqual(['from the phone']);
  });

  it('after the moment written during a save that succeeded is removed', async () => {
    open();
    await write('one');
    const signer = await startSave();
    close();
    reopen();
    await addNote('two');
    await signer.succeed();
    removeNote(0);
    close();
    await savedElsewhere(entry('phone', NOW + 60, 'from the phone'));
    reopen();
    expect(await screen.findByText('from the phone')).toBeVisible();
    expect(onScreen()).toEqual(['from the phone']);
  });

  it('after it is removed while the save runs, which then fails', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await addNote('second');
    const signer = await startSave();
    close();
    reopen();
    removeNote(0);
    close();
    await signer.fail();
    // There is nothing to go back for.
    expect(lastToast()).toMatchObject({ title: LATE_TITLE, description: 'Your signer did not respond.' });
    await savedElsewhere(entry('phone', NOW - 10, 'from the phone'));
    reopen();
    expect(await screen.findByText('from the phone')).toBeVisible();
    expect(onScreen()).toEqual(['from the phone']);
  });

  it('after all the text that failed to save is cleared', async () => {
    await failSecond();
    fireEvent.click(screen.getByRole('button', { name: /edit this moment/i }));
    removeNote(0);
    fireEvent.change(screen.getByTestId('editor'), { target: { value: '' } });
    close();
    reopen();
    await act(async () => {});
    expect(onScreen()).toEqual(['morning walk']);
  });

  describe('also when the person tapped Private on a day that is already private', () => {
    const tapPrivate = async () => {
      await choose('Public');
      await choose('Private');
    };

    it('and the save failed', async () => {
      stored = [{ ...entry('base', NOW - 1000, 'CT:old'), tags: [...entry('x', 0).tags, ['encrypted', 'nip44']] }];
      open();
      await screen.findByText('old');
      await addNote('second');
      const signer = await startSave();
      close();
      await signer.fail();
      reopen();
      await act(async () => {});
      await tapPrivate();
      removeNote(0);
      close();
      await savedElsewhere(entry('phone', NOW - 10, 'from the phone'));
      reopen();
      expect(await screen.findByText('from the phone')).toBeVisible();
    });

    it.each(['open', 'closed'])('and the save succeeded with the window %s', async (how) => {
      open();
      await write('one');
      const signer = await startSave();
      close();
      reopen();
      await addNote('two');
      if (how === 'closed') close();
      await signer.succeed();
      if (how === 'closed') reopen();
      await act(async () => {});
      await tapPrivate();
      removeNote(0);
      close();
      await savedElsewhere(entry('phone', NOW + 60, 'from the phone'));
      reopen();
      expect(await screen.findByText('from the phone')).toBeVisible();
    });
  });

  it('but a removed saved moment is unsaved too', async () => {
    stored = [entry('base', NOW - 1000, 'one\n\ntwo')];
    open();
    fireEvent.click((await screen.findAllByRole('button', { name: /edit this moment/i }))[1]);
    removeNote(0);
    const signer = await startSave();
    close();
    await signer.fail();
    for (let i = 0; i < 2; i++) {
      reopen();
      await act(async () => {});
      expect(onScreen()).toEqual(['one']);
      close();
    }
  });

  it('and so is a switch to Private, however often the day is reopened', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await screen.findByText('morning walk');
    await choose('Private');
    const signer = await startSave();
    close();
    await signer.fail();
    expect(lastToast().description).toMatch(/reopen that day and save again/i);
    for (let i = 0; i < 2; i++) {
      reopen();
      await act(async () => {});
      expectVisibility('Private');
      close();
    }
    reopen();
    await press(/save entry/i);
    await waitFor(() => expect(saved()).toEqual(['CT:morning walk']));
  });

  it('a window that turned Private by itself, for a private version from another device, shows that version', async () => {
    await failSecond();
    await savedElsewhere({
      ...entry('phone', NOW - 10, 'CT:from the phone'),
      tags: [...entry('x', 0).tags, ['encrypted', 'nip44']],
    });
    await waitFor(() => expectVisibility('Private'));
    removeNote(0);
    close();
    reopen();
    expect(await screen.findByText('from the phone')).toBeVisible();
    expectVisibility('Private');
  });
});

describe('a Private day switched to Public, reopened while that save is running', () => {
  const PRIVATE_DAY = { ...entry('base', NOW - 1000, 'CT:old'), tags: [...entry('x', 0).tags, ['encrypted', 'nip44']] };
  /** Private already, or saved as Private in this same window first. */
  const openPrivate = async (how: string) => {
    if (how === 'loaded') {
      stored = [PRIVATE_DAY];
      open();
      await screen.findByText('old');
      return;
    }
    open();
    await write('old');
    await press(/save entry/i);
    await screen.findByText('old');
    await waitFor(() => expect(saved()).toHaveLength(1));
  };

  it.each([
    ['loaded', 'succeed'],
    ['loaded', 'fail'],
    ['saved in this window', 'succeed'],
    ['saved in this window', 'fail'],
  ] as const)('says Public throughout: %s, then %s', async (how, end) => {
    await openPrivate(how);
    await choose('Public');
    const signer = await startSave();
    close();
    reopen();
    await act(async () => {});
    expectVisibility('Public');
    await signer[end]();
    expectVisibility('Public');
    if (end === 'succeed') expect(current()!.content).toBe('old');
    close();
    reopen();
    await act(async () => {});
    expectVisibility('Public');
  });

  it('but a private version from another device still turns it Private', async () => {
    await openPrivate('loaded');
    await choose('Public');
    const signer = await startSave();
    close();
    await signer.fail();
    await savedElsewhere({ ...PRIVATE_DAY, id: 'phone', created_at: NOW - 10, content: 'CT:from the phone' });
    reopen();
    await waitFor(() => expectVisibility('Private'));
  });
});

describe('a save that succeeds after its window closed', () => {
  it('counts for its day, from any page', async () => {
    const view = open();
    await write('one');
    const signer = await startSave();
    close();
    view.unmount();
    await signer.succeed();
    expect(lastToast().title).toMatch(/private reflection saved/i);
    expect(client.getQueryData<NostrEvent[]>(['gratitude-entries', ME])?.map(dOf)).toEqual([D]);
    open();
    expect(await screen.findByText('one')).toBeVisible();
    expect(editors()).toEqual([]);
    expectVisibility('Private');
  });

  it.each([
    ['empty', null],
    ['saved before it', NOW - 500],
    ['saved with a later date', NOW + 50],
  ])("changes nothing in another day's window: %s", async (_, at) => {
    if (at) stored = [entry('next', at, 'next day', NEXT.dateString)];
    open();
    await write('my secret');
    const signer = await startSave();
    openOther(NEXT);
    await choose('Public');
    if (at) await addNote('a draft');
    else await write('a draft');
    await signer.succeed();

    expect(screen.queryByText('my secret')).not.toBeInTheDocument();
    expect(editors()).toEqual(['a draft']);
    expectVisibility('Public');
    await press(/save entry/i);
    await waitFor(() => expect(saved(NEXT.dateString)).toEqual([at ? 'next day\n\na draft' : 'a draft']));
    expect(saved()).toEqual(['CT:my secret']);
    openOther(DAY);
    expect(await screen.findByText('my secret')).toBeVisible();
    expectVisibility('Private');
  });

  it('Share still posts its note once', async () => {
    open();
    await write('for everyone');
    await choose('Public');
    const signer = await startSave(/share to nostr/i);
    close();
    await signer.succeed();
    await waitFor(() => expect(sent.map((e) => e.kind)).toEqual([36669, 1]));
    expect(sent[1].content).toContain('for everyone');
  });
});

describe('a save that fails after its window closed', () => {
  it('names the day and the cause, and reopening brings the text back as Private', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('my secret');
    await choose('Private');
    const signer = await startSave();
    close();
    await signer.fail();
    expect(lastToast()).toEqual({
      title: LATE_TITLE,
      description:
        "Your signer did not respond. It's only on this page for now. Reopen that day and save again before you reload or close this page.",
      variant: 'destructive',
    });
    reopen();
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    expect(screen.queryByText(STILL_SAVING)).not.toBeInTheDocument();
    await press(/save entry/i);
    await waitFor(() => expect(saved()).toEqual(['CT:my secret']));
  });

  it("changes nothing in another day's window", async () => {
    open();
    await write('my secret');
    const signer = await startSave();
    openOther(NEXT);
    await choose('Public');
    await write('a draft');
    await signer.fail();
    expect(lastToast().title).toBe(LATE_TITLE);
    expect(editors()).toEqual(['a draft']);
    expectVisibility('Public');
    openOther(DAY);
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
  });

  it('keeps the usual message and the text when the day is open again', async () => {
    open();
    await write('my secret');
    const signer = await startSave();
    close();
    reopen();
    await signer.fail();
    expect(lastToast()).toEqual({
      title: 'Failed to save',
      description: 'Your signer did not respond. Nothing was saved. Your notes are still here. Check your signer app and try again.',
      variant: 'destructive',
    });
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    // It stays until it's saved, with later edits, or until it's cleared.
    fireEvent.change(screen.getByTestId('editor'), { target: { value: 'my secret, edited' } });
    close();
    reopen();
    expect(editors()).toEqual(['my secret, edited']);
    fireEvent.change(screen.getByTestId('editor'), { target: { value: '' } });
    close();
    reopen();
    await act(async () => {});
    expect(editors()).toEqual(['']);
  });

  it('says so when the day changed on another device, and keeps refusing', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('my words');
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { req } = nostr;
    nostr.req = async function* (...args) { await held; yield* req(...args); };
    await press(/save entry/i);
    close();
    stored.push(entry('phone', NOW - 10, 'from the phone'));
    await act(async () => answer());
    nostr.req = req;
    await toasted(/wasn't saved/);
    expect(lastToast()).toEqual({
      title: LATE_TITLE,
      description:
        'This day changed on another device. Your writing is only on this page for now. Reopen that day and copy anything you want to keep, then reload the page to see the latest version.',
      variant: 'destructive',
    });
    reopen();
    await act(async () => {});
    expect(editors()).toEqual(['my words']);
    await press(/save entry/i);
    await toasted(/changed on another device/i);
    expect(lastToast().description).toBe(
      'Nothing was saved. Your notes are still here. To see the latest version, copy anything you want to keep, then reload the page.'
    );
    expect(sent).toEqual([]);
  });

  it("doesn't say to reopen a day from last year without an entry, which the calendar doesn't list", async () => {
    client.setQueryData(['gratitude-entries', ME], [entry('other', NOW - 1000, 'another day', '2026-06-12')]);
    open();
    await write('one');
    const signer = await startSave();
    close();
    vi.setSystemTime(new Date('2027-01-01T00:01:00'));
    await signer.fail();
    expect(lastToast().description).toBe("Your signer did not respond. It's only on this page for now.");
  });

  it('says to reopen a day from last year that has an entry, which the calendar still lists', async () => {
    stored = [entry('base', NOW - 1000)];
    client.setQueryData(['gratitude-entries', ME], stored);
    open();
    await edit('my words');
    const signer = await startSave();
    close();
    vi.setSystemTime(new Date('2027-01-01T00:01:00'));
    await signer.fail();
    expect(lastToast().description).toBe(
      "Your signer did not respond. It's only on this page for now. Reopen that day and save again before you reload or close this page."
    );
    reopen();
    expect(editors()).toEqual(['my words']);
  });

  it('deleting the day drops the text too', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('my words');
    const signer = await startSave();
    close();
    await signer.fail();
    reopen();
    fireEvent.click(await screen.findByRole('button', { name: /delete entry/i }));
    fireEvent.click(await screen.findByRole('button', { name: /request deletion/i }));
    await toasted(/deletion requested/i);
    reopen();
    await act(async () => {});
    expect(editors()).toEqual(['']);
  });
});

describe('the account changes before the save finishes', () => {
  // AccountRelayProvider does this for every account change (tested there).
  const switchAccount = () => act(() => forgetOtherAccounts('b'.repeat(64)));

  it('the text is gone, and a failure says so', async () => {
    const view = open();
    await write('my secret');
    const signer = await startSave();
    close();
    view.unmount();
    switchAccount();
    await signer.fail();
    expect(lastToast()).toEqual({
      title: LATE_TITLE,
      description: 'The signed-in account changed before the save finished, so your writing is no longer on this page.',
      variant: 'destructive',
    });
    open();
    await act(async () => {});
    expect(editors()).toEqual(['']);
  });

  it('a save that still succeeds puts no readable text back in memory, and posts no note', async () => {
    const view = open();
    await write('my secret');
    fireEvent.click(await screen.findByRole('button', { name: /share to nostr/i }));
    const signer = await startSave(/share publicly/i);
    view.unmount();
    switchAccount();
    await signer.succeed();
    expect(saved()).toEqual(['CT:my secret']);
    expect(sent).toHaveLength(1);
    const readable = client.getQueryCache().getAll().filter((q) => JSON.stringify(q.state.data)?.includes('"my secret'));
    expect(readable).toEqual([]);
    // Back on the first account, the day is read from relays.
    open();
    expect(await screen.findByText('my secret')).toBeVisible();
  });

  it('nothing is signed when it changes while the text is being encrypted', async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    encrypt.mockImplementationOnce(async (_, text) => { await held; return `CT:${text}`; });
    const view = open();
    await write('my secret');
    await press(/save entry/i);
    await waitFor(() => expect(encrypt).toHaveBeenCalled());
    view.unmount();
    switchAccount();
    await act(async () => answer());
    await toasted(/wasn't saved/);
    expect(signEvent).not.toHaveBeenCalled();
  });
});

it('an account has one running save at a time, whatever the day', () => {
  const draft = { notes: [], isPrivate: true, chosen: false, base: null, baseContent: '', baseIsPrivate: false };
  const first = startDaySave(ME, D, draft)!;
  expect(startDaySave(ME, D, draft)).toBeNull();
  expect(startDaySave(ME, NEXT.dateString, draft)).toBeNull();
  first.fail();
  expect(startDaySave(ME, D, draft)).not.toBeNull();
});

it('the waiting text never reaches browser storage', async () => {
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  open();
  await write('my secret');
  const signer = await startSave();
  close();
  await signer.fail();
  reopen();
  await addNote('another');
  close();
  expect(JSON.stringify(setItem.mock.calls)).not.toMatch(/my secret|another/);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/my secret|another/);
});

describe('a save started before midnight, with the page left and reopened after it', () => {
  const PAST: DayInfo = { ...DAY, isToday: false, isPast: true };
  const openAfterMidnight = () => {
    open();
    act(() => setDay(PAST));
  };
  const expectReadOnly = () => {
    expect(editors()).toEqual([]);
    expect(screen.queryByRole('button', { name: /save entry/i })).not.toBeInTheDocument();
  };
  /** Save, then leave for another page (Library). */
  const saveAndLeave = async () => {
    const view = open();
    await write('my secret');
    const signer = await startSave();
    close();
    view.unmount();
    return signer;
  };

  it('a failed save can be finished, then the day is read-only', async () => {
    const signer = await saveAndLeave();
    await signer.fail();
    openAfterMidnight();
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    await press(/save entry/i);
    await waitFor(() => expect(saved()).toEqual(['CT:my secret']));
    expect(await screen.findByText('my secret')).toBeVisible();
    expectReadOnly();
    close();
    reopen();
    expect(await screen.findByText('my secret')).toBeVisible();
    expectReadOnly();
  });

  it('a running save shows its text, then the day is read-only', async () => {
    const signer = await saveAndLeave();
    openAfterMidnight();
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    expect(screen.getByRole('status')).toHaveTextContent(STILL_SAVING);
    await signer.succeed();
    expect(await screen.findByText('my secret')).toBeVisible();
    expectReadOnly();
  });

  it('a running save that fails leaves the text there to save again', async () => {
    const signer = await saveAndLeave();
    openAfterMidnight();
    await signer.fail();
    expect(editors()).toEqual(['my secret']);
    expectVisibility('Private');
    expect(screen.getByRole('button', { name: /save entry/i })).toBeEnabled();
  });

  it('what was typed after the save started can still be saved', async () => {
    const signer = await saveAndLeave();
    openAfterMidnight();
    await addNote('two');
    await signer.succeed();
    expect(editors()).toEqual(['two']);
    await press(/save entry/i);
    await waitFor(() => expect(saved().at(-1)).toBe('CT:my secret\n\ntwo'));
    await waitFor(expectReadOnly);
  });

  it('a change on another device is still refused', async () => {
    const signer = await saveAndLeave();
    await signer.fail();
    stored.push(entry('phone', NOW + 5, 'from the phone'));
    openAfterMidnight();
    await press(/save entry/i);
    await toasted(/changed on another device/i);
    expect(sent).toEqual([]);
    expect(editors()).toEqual(['my secret']);
  });

  it('clearing the text makes the day read-only', async () => {
    const signer = await saveAndLeave();
    await signer.fail();
    openAfterMidnight();
    fireEvent.change(screen.getByTestId('editor'), { target: { value: '' } });
    close();
    reopen();
    expectReadOnly();
  });

  it.each(['fails', 'succeeds', 'fails after the moment is removed'])(
    'so does removing the only unsaved moment of a saved day: the save %s',
    async (how) => {
      stored = [entry('base', NOW - 1000)];
      const view = open();
      await addNote('second');
      const signer = await startSave();
      close();
      view.unmount();
      openAfterMidnight();
      if (how === 'succeeds') {
        await addNote('third');
        await signer.succeed();
      } else if (how === 'fails') {
        await signer.fail();
      }
      removeNote(-1);
      close();
      if (how === 'fails after the moment is removed') await signer.fail();
      reopen();
      await act(async () => {});
      expect(onScreen()).toEqual(how === 'succeeds' ? ['morning walk', 'second'] : ['morning walk']);
      expectReadOnly();
    }
  );

  it('so does an account change', async () => {
    const signer = await saveAndLeave();
    await signer.fail();
    act(() => forgetOtherAccounts('b'.repeat(64)));
    openAfterMidnight();
    expectReadOnly();
  });

  it('a past day with nothing waiting is read-only, also after a draft that was never saved', async () => {
    const view = open();
    await write('never saved');
    close();
    view.unmount();
    openAfterMidnight();
    await act(async () => {});
    expectReadOnly();
    expect(screen.getByText(/no reflection was recorded/i)).toBeVisible();
  });
});

describe('a saved day, when its window closes, never brings back old or deleted text', () => {
  /** A new day, saved, with its window still open. */
  const saveNew = async () => {
    open();
    await write('my words');
    await press(/save entry/i);
    await toasted(/reflection saved/i);
  };
  /** The calendar page lets go of a day once its window has closed. */
  const reopened = async () => {
    openOther(NEXT);
    openOther(DAY);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20))); // until it's on screen
    return onScreen();
  };
  const readAgain = () => act(() => client.invalidateQueries({ queryKey: ['gratitude-entry', ME, D] }));

  it('normally it is what the day shows, without reading it again', async () => {
    await saveNew();
    const read = vi.spyOn(nostr, 'query');
    expect(await reopened()).toEqual(['my words']);
    expect(read.mock.calls.filter(([[{ '#d': days }]]) => days?.includes(D))).toEqual([]);
  });

  it('not after the day was deleted in another tab', async () => {
    await saveNew();
    addEntryTombstone(ME, D, NOW + 10);
    expect(await reopened()).toEqual(['[]']);
  });

  it.each([['newer', NOW + 60], ['just as new', NOW]])('not over a version that is %s', async (_age, date) => {
    await saveNew();
    stored = [];
    await savedElsewhere(entry('phone', date, 'from the phone'));
    expect(await reopened()).toEqual(['from the phone']);
  });

  it('not after another read found the day empty', async () => {
    await saveNew();
    stored = [];
    await readAgain();
    expect(await reopened()).toEqual(['[]']);
  });

  it('and then the day is read once more when it opens', async () => {
    await saveNew();
    stored = [];
    await readAgain();
    stored = [entry('phone', NOW + 60, 'from the phone')];
    expect(await reopened()).toContain('from the phone');
  });

  it('nor instead of reading a day that changed on another device', async () => {
    await saveNew();
    stored.push(entry('phone', NOW + 60, 'from the phone'));
    await press(/save entry/i);
    await toasted(/changed on another device/i);
    expect(await reopened()).toEqual(['from the phone']);
  });
});
