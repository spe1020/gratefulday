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
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  stored = [];
  sent.length = 0;
  deadRelays.clear();
  nip44.supported = true;
  delete settings.privacyDefault;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
});
afterEach(() => {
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

  it("doesn't say to reopen a day from last year, which the calendar no longer lists", async () => {
    open();
    await write('one');
    const signer = await startSave();
    close();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T00:01:00') });
    await signer.fail();
    vi.useRealTimers();
    expect(lastToast().description).toBe("Your signer did not respond. It's only on this page for now.");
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
  const draft = { notes: [], isPrivate: true, chosen: false, base: null, baseContent: '' };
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
