import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NostrEvent } from '@nostrify/nostrify';
import type { DayPublishInput } from '@/hooks/useDayPublish';
import type { DayInfo } from '@/lib/gratitudeUtils';

// Who can read a day: what the Public/Private control starts on, what may move
// it, and what gets stored as the default. Based on Audit's probe. Settings and
// signer support are the real code; only relays, the signer and publishing are
// stubbed, because the bugs were in how those pieces meet.
type PublishCallbacks = { onSuccess: (event: NostrEvent) => void };
type EntryEvent = Pick<NostrEvent, 'kind' | 'content' | 'tags' | 'created_at'>;
const queryForWrite = vi.fn();
const queryForDisplay = vi.fn();
const saveEntry = vi.fn<(event: EntryEvent, callbacks: PublishCallbacks) => void>();
const publishSettings = vi.fn();
const toast = vi.fn();
const entryQuery = vi.fn();
const makeSigner = (decrypt: (pubkey: string, text: string) => Promise<string> = async (_, text) => text.slice(3)) => ({
  nip44: { encrypt: vi.fn(async (_: string, text: string) => `CT:${text}`), decrypt: vi.fn(decrypt) },
});
let user: { pubkey: string; method: string; signer: Partial<ReturnType<typeof makeSigner>> } | undefined;

vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ toast }) }));
const nostr = {};
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
const relays = ['a', 'b', 'c'].map((name) => ({ url: `wss://${name}`, read: true, write: true }));
const appContext = { config: { relayMetadata: { relays } } };
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => appContext }));
const relayListGate = async () => ({ relays });
vi.mock('@/hooks/useRelayListGate', () => ({ useRelayListGate: () => relayListGate }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
vi.mock('@/hooks/useNostrPublish', () => ({
  // Settings and days are both published through mutateAsync.
  useNostrPublish: () => ({
    mutate: saveEntry,
    mutateAsync: (event: EntryEvent) =>
      event.kind === 36669
        ? new Promise<NostrEvent>((onSuccess) => saveEntry(event, { onSuccess }))
        : publishSettings(event),
    isPending: false,
  }),
  SignerTimeoutError: class SignerTimeoutError extends Error {},
}));
vi.mock('@/hooks/useDayPublish', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useDayPublish')>()),
  // The day's own publish path; the spy gets its outcome as callbacks.
  useDayPublish: () => async ({ build, onSigned, claim }: DayPublishInput) => {
    try {
      const template = (await build()) as EntryEvent;
      onSigned?.();
      const event = await new Promise<NostrEvent>((onSuccess) => saveEntry(template, { onSuccess }));
      return { event, status: 'confirmed', wasPublic: false };
    } finally {
      claim.release();
    }
  },
}));
vi.mock('@/lib/relayQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/relayQuery')>()),
  queryForWrite: (...args: unknown[]) => queryForWrite(...args),
  queryForDisplay: (...args: unknown[]) => queryForDisplay(...args),
}));
vi.mock('@/hooks/useDecryptedEntry', () => ({
  useDecryptedEntry: (entry: NostrEvent | null | undefined) => ({
    content: entry ? entry.content.replace('CT:', '') : '',
    isEncrypted: false,
    isDecrypting: false,
    decryptError: null,
  }),
}));
vi.mock('@/hooks/useGratitudeEntries', () => ({ useGratitudeEntry: () => entryQuery() }));
vi.mock('@/hooks/useDeleteGratitudeEntry', () => ({
  useDeleteGratitudeEntry: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/useEntryBaseCheck', () => ({
  useEntryBaseCheck: () => async () => ({ status: 'ok', newestAt: undefined }),
}));
vi.mock('./AutocompleteTextarea', () => ({
  AutocompleteTextarea: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea data-testid="editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock('./auth/LoginDialog', () => ({ default: () => null }));

import { DayDetailDialog } from './DayDetailDialog';
import { resetDayLocks } from '@/lib/dayLock';
import { resetDaySaves } from '@/lib/daySaves';
import { resetSettingsSync } from '@/lib/settingsSync';

const TODAY: DayInfo = {
  dayOfYear: 164,
  date: new Date('2026-06-13T00:00:00Z'),
  dateString: '2026-06-13',
  isToday: true,
  isFuture: false,
  isPast: false,
  isUnlocked: true,
};
const TOMORROW: DayInfo = {
  ...TODAY,
  dayOfYear: 165,
  date: new Date('2026-06-14T00:00:00Z'),
  dateString: '2026-06-14',
};

const settingsEvent = (settings: object): NostrEvent => ({
  id: 'settings',
  pubkey: 'pk',
  kind: 30078,
  created_at: 1000,
  content: `CT:${JSON.stringify(settings)}`,
  tags: [['d', 'gratefulday:settings']],
  sig: '',
});
const entryEvent = (id: string, content: string): NostrEvent => ({
  id,
  pubkey: 'pk',
  kind: 36669,
  created_at: 1000,
  content,
  tags: [['d', TODAY.dateString], ...(content.startsWith('CT:') ? [['encrypted', 'nip44']] : [])],
  sig: '',
});

const PRIVACY_KEY = 'gratefulday:privacy-default:v1';
const PENDING_KEY = 'gratefulday:privacy-default-pending:v1';
const SUPPORT_KEY = 'gratefulday:nip44-support:v1';
const storeLocal = (key: string, value: boolean) => localStorage.setItem(key, JSON.stringify({ pk: value }));
const localDefault = (): boolean | undefined => JSON.parse(localStorage.getItem(PRIVACY_KEY) ?? '{}').pk;

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const dialog = (day = TODAY) => <DayDetailDialog day={day} open onOpenChange={() => {}} />;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const openDay = async () => {
  const view = render(dialog(), { wrapper });
  await flush();
  return view;
};
const control = () => screen.getByRole('button', { name: /visibility:/i });
const expectVisibility = (value: 'Private' | 'Public') =>
  expect(control()).toHaveAttribute('aria-label', `Visibility: ${value}`);
const write = (text: string) =>
  fireEvent.change(screen.getAllByTestId('editor').at(-1)!, { target: { value: text } });
const clickSave = async () => {
  fireEvent.click(screen.getByRole('button', { name: /save entry/i }));
  await flush();
};
/**
 * Save, and let the publish succeed. Returns the event that went out. Waits
 * without `act`, which would hold back every render until the save is over: the
 * renders in the middle of a save are where the visibility used to flip.
 */
const save = async (id: string) => {
  const before = saveEntry.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: /save entry/i }));
  await waitFor(() => expect(saveEntry).toHaveBeenCalledTimes(before + 1));
  const [event, callbacks] = saveEntry.mock.calls[before];
  await act(async () => callbacks.onSuccess({ ...event, id, pubkey: 'pk', sig: '' }));
  await flush();
  return event;
};
const publishedDefaults = () =>
  publishSettings.mock.calls.map(([event]) => JSON.parse(event.content.slice(3)).privacyDefault);
/** A signer that holds every decrypt until `release` is called. */
const slowSigner = () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return {
    signer: makeSigner(async (_, text) => { await gate; return text.slice(3); }),
    release: async () => { await act(async () => release()); await flush(); },
  };
};

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  resetSettingsSync();
  resetDaySaves();
  resetDayLocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  user = { pubkey: 'pk', method: 'bunker', signer: makeSigner() };
  entryQuery.mockReturnValue({ data: null });
  queryForDisplay.mockResolvedValue([]);
  queryForWrite.mockResolvedValue([]);
  publishSettings.mockImplementation(async (event: EntryEvent) => ({ ...event, pubkey: 'pk' }));
});

describe('a new entry when the person\'s choice isn\'t known (Audit case A)', () => {
  it.each(['bunker', 'extension', 'nsec'])('starts on Private and saves encrypted: %s', async (method) => {
    user!.method = method;
    await openDay();
    expectVisibility('Private');
    write('my secret');
    expect((await save('n1')).content).toBe('CT:my secret');
  });

  it('starts on Private while stored settings are still locked, and leaves them alone', async () => {
    const { signer, release } = slowSigner();
    user!.signer = signer;
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    queryForWrite.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    await openDay();
    expectVisibility('Private');
    write('my secret');
    expect((await save('n1')).content).toBe('CT:my secret');
    await release();
    expectVisibility('Private');
    expect(publishedDefaults()).not.toContain(false);
    expect(localDefault()).not.toBe(false);
  });

  it('starts on Private when the signer refuses to unlock the settings', async () => {
    user!.signer = makeSigner(async () => { throw new Error('refused'); });
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    await openDay();
    expectVisibility('Private');
  });

  it('still starts on Public when the person chose Public before', async () => {
    storeLocal(PRIVACY_KEY, false);
    await openDay();
    expectVisibility('Public');
  });
});

describe('an open entry never moves from Private to Public without a tap (Audit case B)', () => {
  it('a stored Public choice that arrives late', async () => {
    const { signer, release } = slowSigner();
    user!.signer = signer;
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    await openDay();
    write('my secret');
    await release();
    expect(localDefault()).toBe(false); // it did arrive
    expectVisibility('Private');
    expect((await save('n1')).content).toBe('CT:my secret');
  });

  it('the save that first proves the signer can encrypt, then a second save', async () => {
    storeLocal(PRIVACY_KEY, false);
    queryForWrite.mockRejectedValue(new Error('incomplete'));
    await openDay();
    expectVisibility('Public');
    fireEvent.click(control());
    write('my secret');
    expect((await save('n1')).content).toBe('CT:my secret');
    expect(JSON.parse(localStorage.getItem(SUPPORT_KEY)!).pk).toBe(true);
    expectVisibility('Private');

    fireEvent.click(screen.getByRole('button', { name: /add another/i }));
    write('second note');
    expect((await save('n2')).content).toBe('CT:my secret\n\nsecond note');
  });

  it('a Public day the person switched to Private, saved again', async () => {
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'first note') });
    await openDay();
    expectVisibility('Public');
    fireEvent.click(control());
    expect((await save('n1')).content).toBe('CT:first note');
    expectVisibility('Private');
  });

  it('a Public version of the day that turns up after opening', async () => {
    const view = await openDay();
    write('my secret');
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'first note') });
    view.rerender(dialog());
    await flush();
    expect(screen.getByText('first note')).toBeVisible();
    expectVisibility('Private');
    expect((await save('n1')).content).toBe('CT:first note\n\nmy secret');
  });
});

describe('moves that can only hide more', () => {
  it('a stored Private choice that arrives late replaces an untouched Public start', async () => {
    const { signer, release } = slowSigner();
    user!.signer = signer;
    storeLocal(PRIVACY_KEY, false);
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    await openDay();
    expectVisibility('Public');
    await release();
    expectVisibility('Private');
  });

  it('but not a Public the person tapped', async () => {
    const { signer, release } = slowSigner();
    user!.signer = signer;
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    await openDay();
    fireEvent.click(control());
    await release();
    expect(localDefault()).toBe(true);
    expectVisibility('Public');
  });

  it('a private version of the day that turns up after opening makes it Private', async () => {
    const view = await openDay();
    fireEvent.click(control());
    expectVisibility('Public');
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'CT:private note') });
    view.rerender(dialog());
    await flush();
    expectVisibility('Private');
  });

  it('a private day the person made Public stays Public after saving', async () => {
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'CT:private note') });
    const view = await openDay();
    expectVisibility('Private');
    fireEvent.click(control());
    const event = await save('n1');
    expect(event.content).toBe('private note');
    expectVisibility('Public');
    entryQuery.mockReturnValue({ data: entryEvent('n1', 'private note') });
    view.rerender(dialog());
    await flush();
    expectVisibility('Public');
  });

  it("the person's own private save coming back from relays doesn't undo a later tap", async () => {
    const view = await openDay();
    write('my secret');
    await save('n1');
    fireEvent.click(control());
    expectVisibility('Public');
    entryQuery.mockReturnValue({ data: entryEvent('n1', 'CT:my secret') });
    view.rerender(dialog());
    await flush();
    expectVisibility('Public');
  });
});

describe('a saved day keeps its own visibility', () => {
  it('waits for the day to finish loading before deciding', async () => {
    entryQuery.mockReturnValue({ data: null, isFetching: true });
    const view = await openDay();
    expect(screen.queryByRole('button', { name: /visibility:/i })).toBeNull();
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'public note') });
    view.rerender(dialog());
    await flush();
    expectVisibility('Public');
  });

  it('each day starts fresh', async () => {
    const view = await openDay();
    fireEvent.click(control());
    expectVisibility('Public');
    view.rerender(dialog(TOMORROW));
    await flush();
    expectVisibility('Private');
  });

  it('reopening the same day forgets a Public tap that was never saved', async () => {
    const view = await openDay();
    fireEvent.click(control());
    expectVisibility('Public');
    view.rerender(<DayDetailDialog day={TODAY} open={false} onOpenChange={() => {}} />);
    await flush();
    view.rerender(dialog());
    await flush();
    expectVisibility('Private');
  });

  it('so does each account', async () => {
    const view = await openDay();
    fireEvent.click(control());
    user = { ...user!, pubkey: 'pk-other' };
    view.rerender(dialog());
    await flush();
    expectVisibility('Private');
  });
});

describe('what is stored as the default', () => {
  it('a starting Public the person never touched is not stored', async () => {
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'public note') });
    queryForWrite.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    await openDay();
    expect((await save('n1')).content).toBe('public note');
    expect(localDefault()).not.toBe(false);
    expect(publishedDefaults()).not.toContain(false);
  });

  it('a starting Private the person never touched is not stored either', async () => {
    await openDay();
    write('my secret');
    await save('n1');
    expect(localDefault()).toBeUndefined();
  });

  it('a tapped Public is stored, and the next new day starts on it', async () => {
    const view = await openDay();
    write('for everyone');
    fireEvent.click(control());
    expect((await save('n1')).content).toBe('for everyone');
    expect(localDefault()).toBe(false);
    expect(publishedDefaults()).toEqual([false]);
    view.rerender(dialog(TOMORROW));
    await flush();
    expectVisibility('Public');
  });

  it('the Share button follows the same rule', async () => {
    entryQuery.mockReturnValue({ data: entryEvent('n0', 'public note') });
    await openDay();
    fireEvent.click(screen.getByRole('button', { name: /share to nostr/i }));
    await waitFor(() => expect(saveEntry).toHaveBeenCalledTimes(1));
    await flush();
    expect(localDefault()).toBeUndefined();
    expect(publishedDefaults()).toEqual([]);
  });

  it('an earlier Private that never reached relays is sent with the next save', async () => {
    storeLocal(PRIVACY_KEY, true);
    storeLocal(PENDING_KEY, true);
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    queryForWrite.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    await openDay();
    write('my secret');
    await save('n1');
    expect(publishedDefaults()).toEqual([true]);
  });

  // Older versions could leave a waiting Public behind without a tap.
  it.each([
    ['a private day', 'CT:my secret'],
    ['a public day', 'public note'],
  ])('a waiting Public is not sent by saving %s untouched', async (_, content) => {
    storeLocal(PRIVACY_KEY, false);
    storeLocal(PENDING_KEY, false);
    entryQuery.mockReturnValue({ data: entryEvent('n0', content) });
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    queryForWrite.mockResolvedValue([settingsEvent({ privacyDefault: true })]);
    await openDay();
    expect((await save('n1')).content).toBe(content);
    expect(publishedDefaults()).toEqual([]);
  });

  it('a tapped Private replaces a waiting Public', async () => {
    storeLocal(PRIVACY_KEY, false);
    storeLocal(PENDING_KEY, false);
    queryForDisplay.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    queryForWrite.mockResolvedValue([settingsEvent({ privacyDefault: false })]);
    await openDay();
    write('my secret');
    fireEvent.click(control());
    await save('n1');
    expect(publishedDefaults()).toEqual([true]);
  });
});

describe('a signer that cannot encrypt', () => {
  const unsupported = /doesn't support NIP-44 encryption\. Nothing was saved\. Your notes are still here\. Switch to Public/;
  const hint = /Entries\s+will be saved publicly/;

  it('stops a Private save, keeps the notes, and lets the person switch to Public', async () => {
    user = { pubkey: 'pk', method: 'extension', signer: {} };
    await openDay();
    expectVisibility('Private');
    expect(screen.queryByText(hint)).toBeNull();
    write('my secret');
    await clickSave();
    expect(saveEntry).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringMatching(unsupported) }));
    expect(screen.getByTestId('editor')).toHaveValue('my secret');
    expectVisibility('Private');

    fireEvent.click(control());
    expect(screen.getByText(hint)).toBeVisible();
    expect((await save('n1')).content).toBe('my secret');
  });

  it('found out while the entry is open: stays on Private with the control in view', async () => {
    const view = await openDay();
    write('my secret');
    expectVisibility('Private');
    storeLocal(SUPPORT_KEY, false); // what useAppSettings records for a bunker
    view.rerender(dialog());
    await flush();
    expectVisibility('Private');
    user!.signer.nip44!.encrypt.mockRejectedValue(new Error('method not supported'));
    await clickSave();
    expect(saveEntry).not.toHaveBeenCalled();
    expect(screen.getByTestId('editor')).toHaveValue('my secret');
    fireEvent.click(control());
    expect((await save('n1')).content).toBe('my secret');
  });

  it('a stored Private choice is not overridden', async () => {
    user = { pubkey: 'pk', method: 'extension', signer: {} };
    storeLocal(PRIVACY_KEY, true);
    await openDay();
    expectVisibility('Private');
  });
});
