/**
 * Save and delete from the day editor, through the real check, publish and
 * delete hooks, against a small in-memory relay that ranks events as relays
 * do: the newest version of a day wins, and a deletion hides every version
 * dated at or before it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { forwardRef, useState } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';
import type { DayInfo } from '@/lib/gratitudeUtils';

const ME = 'a'.repeat(64);
const D = '2026-06-13';
const ADDRESS = `36669:${ME}:${D}`;
const NOW = 1_781_350_000;
const FIVE_MINUTES = 300;

const RELAYS = ['wss://a', 'wss://b', 'wss://c'];
const deadRelays = new Set<string>();
let stored: NostrEvent[] = [];
const sent: NostrEvent[] = [];

/** The version of the day a relay would serve now, if any. */
function current(): NostrEvent | undefined {
  const deletedAt = Math.max(-1, ...stored.filter((e) => e.kind === 5).map((e) => e.created_at));
  return stored
    .filter((e) => e.kind === 36669 && e.created_at > deletedAt)
    .sort((a, b) => b.created_at - a.created_at)[0];
}
function serve(filters: NostrFilter[]): NostrEvent[] {
  const entry = current();
  const all = [...(entry ? [entry] : []), ...stored.filter((e) => e.kind === 5)];
  return all.filter((e) => filters.some((f) => f.kinds?.includes(e.kind)));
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
const encrypt = vi.fn(async () => 'CIPHERTEXT');
const decrypt = vi.fn<() => Promise<string>>();
const user = { pubkey: ME, method: 'extension', signer: { signEvent, nip44: { encrypt, decrypt } } };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
const nip44 = { supported: false };
vi.mock('@/hooks/useNip44Support', () => ({ useNip44Support: () => nip44, cacheNip44Support: vi.fn() }));
const updateSettings = vi.fn();
vi.mock('@/hooks/useAppSettings', () => ({
  useAppSettings: () => ({ settings: { celebratedMilestones: [] }, updateSettings, isLoading: false }),
}));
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

const DAY: DayInfo = {
  dayOfYear: 164,
  date: new Date('2026-06-13T00:00:00Z'),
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
function deletion(created_at: number): NostrEvent {
  return { id: `del-${created_at}`, pubkey: ME, kind: 5, created_at, content: '', sig: 's', tags: [['a', ADDRESS]] };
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
  render(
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
async function pressDelete() {
  fireEvent.click(await screen.findByRole('button', { name: /delete entry/i }));
  fireEvent.click(await screen.findByRole('button', { name: /request deletion/i }));
}
const toasted = (title: RegExp) =>
  waitFor(() => {
    const call = toast.mock.calls.find(([t]) => title.test(t.title));
    expect(call, `toasts: ${JSON.stringify(toast.mock.calls)}`).toBeTruthy();
    return call![0] as { title: string; description: string };
  });
function expectNothingSent() {
  expect(signEvent).not.toHaveBeenCalled();
  expect(sent).toEqual([]);
  expect(updateSettings).not.toHaveBeenCalled();
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
  stored = [];
  sent.length = 0;
  deadRelays.clear();
  nip44.supported = false;
  decrypt.mockResolvedValue('morning walk');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a version from a device whose clock is ahead', () => {
  it('a save is dated after it, so the save takes effect', async () => {
    stored = [entry('phone', NOW + FIVE_MINUTES)];
    open();
    await edit('morning walk, and coffee');
    await press(/save entry/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].created_at).toBe(NOW + FIVE_MINUTES + 1);
    expect(current()?.content).toBe('morning walk, and coffee');
  });

  it('Share to Nostr dates the day after it, and the public note now', async () => {
    stored = [entry('phone', NOW + FIVE_MINUTES)];
    open();
    await edit('morning walk, and coffee');
    await press(/share to nostr/i);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((e) => [e.kind, e.created_at])).toEqual([
      [36669, NOW + FIVE_MINUTES + 1],
      [1, NOW],
    ]);
  });

  it('a delete is dated after it, so the delete takes effect', async () => {
    stored = [entry('phone', NOW + FIVE_MINUTES)];
    open();
    await pressDelete();
    await toasted(/deletion requested/i);
    expect(sent.map((e) => [e.kind, e.created_at])).toEqual([[5, NOW + FIVE_MINUTES + 1]]);
    expect(current()).toBeUndefined();
  });

  it('a day deleted by that device can be written again', async () => {
    stored = [entry('phone', NOW), deletion(NOW + FIVE_MINUTES)];
    open();
    await write('starting over');
    await press(/save entry/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].created_at).toBe(NOW + FIVE_MINUTES + 1);
    expect(current()?.content).toBe('starting over');
  });

  it('delete here, then write the day again: the new writing is not hidden', async () => {
    stored = [entry('phone', NOW + FIVE_MINUTES)];
    open();
    await pressDelete();
    await toasted(/deletion requested/i);
    await waitFor(() => expect(screen.queryByTestId('editor')).not.toBeInTheDocument());
    setOpen(true);
    await write('starting over');
    await press(/save entry/i);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].created_at).toBe(sent[0].created_at + 1);
    expect(current()?.content).toBe('starting over');
  });

  it('a normal save and delete are still dated now', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('morning walk, and coffee');
    await press(/save entry/i);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].created_at).toBe(NOW);
  });
});

describe('the 600 second limit', () => {
  it('600 seconds ahead is saved', async () => {
    stored = [entry('phone', NOW + 600)];
    open();
    await edit('more');
    await press(/save entry/i);
    await waitFor(() => expect(sent.map((e) => e.created_at)).toEqual([NOW + 601]));
  });

  it('600 seconds ahead is deleted', async () => {
    stored = [entry('phone', NOW + 600)];
    open();
    await pressDelete();
    await waitFor(() => expect(sent.map((e) => [e.kind, e.created_at])).toEqual([[5, NOW + 601]]));
  });

  it.each([/save entry/i, /share to nostr/i])(
    '601 seconds ahead: %s sends nothing, keeps the writing and says why',
    async (button) => {
      stored = [entry('phone', NOW + 601)];
      open();
      await edit('more');
      await press(button);
      const { description } = await toasted(/couldn't save right now/i);
      expect(description).toMatch(/^Nothing was saved\. Your notes are still here\..*clock on one of your devices may be wrong/);
      expectNothingSent();
      expect(screen.getByTestId('editor')).toHaveValue('more');
    }
  );

  it('601 seconds ahead: delete sends nothing and says why', async () => {
    stored = [entry('phone', NOW + 601)];
    open();
    await pressDelete();
    const { description } = await toasted(/couldn't delete right now/i);
    expect(description).toMatch(/^Nothing was deleted\. .*clock on one of your devices may be wrong/);
    expect(description).not.toMatch(/saved/);
    expectNothingSent();
    expect(current()?.id).toBe('phone');
  });

  it('measures after encryption, when the save is about to be signed', async () => {
    nip44.supported = true;
    stored = [{ ...entry('phone', NOW + 601, 'OLD'), tags: [...entry('x', 0).tags, ['encrypted', 'nip44']] }];
    encrypt.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue((NOW + 5) * 1000); // a slow signer
      return 'CIPHERTEXT';
    });
    open();
    await edit('more');
    await press(/save entry/i);
    await waitFor(() => expect(sent.map((e) => e.created_at)).toEqual([NOW + 602]));
  });
});

describe('the check before a delete', () => {
  it('a newer version from the iPhone stops the delete', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await screen.findByText('morning walk');
    stored.push(entry('phone', NOW - 10, 'written on the iPhone'));
    await pressDelete();
    const { description } = await toasted(/changed on another device/i);
    expect(description).toMatch(/^Nothing was deleted\./);
    expectNothingSent();
    expect(current()?.content).toBe('written on the iPhone');
  });

  it('too few relays answering stops the delete', async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await screen.findByText('morning walk');
    deadRelays.add('wss://a').add('wss://b');
    await pressDelete();
    const { description } = await toasted(/couldn't delete right now/i);
    expect(description).toMatch(/^Nothing was deleted\. Not enough of your relays answered/);
    expectNothingSent();
    expect(current()?.id).toBe('base');
  });

  it("save then delete in the same window: the person's own save is not 'another device'", async () => {
    stored = [entry('base', NOW - 1000)];
    open();
    await edit('morning walk, and coffee');
    await press(/save entry/i);
    await toasted(/reflection saved/i);
    await pressDelete();
    await toasted(/deletion requested/i);
    expect(sent.map((e) => [e.kind, e.created_at])).toEqual([[36669, NOW], [5, NOW + 1]]);
    expect(current()).toBeUndefined();
  });

  const privateEntry = (id: string, created_at: number, dateString = D): NostrEvent => ({
    ...entry(id, created_at, 'CIPHERTEXT', dateString),
    tags: [...entry('x', 0, '', dateString).tags, ['encrypted', 'nip44']],
  });

  it('a private day can be deleted while it is still decrypting', async () => {
    nip44.supported = true;
    decrypt.mockReturnValue(new Promise(() => {}));
    stored = [privateEntry('base', NOW - 1000)];
    open();
    await pressDelete();
    await toasted(/deletion requested/i);
    expect(current()).toBeUndefined();
  });

  it("a day still decrypting is checked against its own version, not the last day's", async () => {
    nip44.supported = true;
    // The last day opened has a later date than everything below, so checking
    // against it would miss the newer iPhone version.
    const yesterday = { ...DAY, dayOfYear: 163, dateString: '2026-06-12', date: new Date('2026-06-12T00:00:00Z') };
    client.setQueryData(['gratitude-entry', ME, '2026-06-12'], entry('yesterday', NOW - 1, 'yesterday', '2026-06-12'));
    client.setQueryData(['gratitude-entry', ME, D], privateEntry('base', NOW - 1000));
    stored = [privateEntry('phone', NOW - 10)];
    open();
    setDay(yesterday);
    await screen.findByText('yesterday');
    decrypt.mockReturnValue(new Promise(() => {}));
    client.removeQueries({ queryKey: ['decrypted-entry'] });
    setDay(DAY);
    await waitFor(() => expect(screen.queryByText('yesterday')).not.toBeInTheDocument());
    await pressDelete();
    await toasted(/changed on another device/i);
    expectNothingSent();
  });
});
