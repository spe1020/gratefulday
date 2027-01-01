/**
 * Past Reflections across New Year, with the real entries hook, list and day
 * window. Only the relays, the signer and unrelated parts of the page are
 * stubbed.
 */
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent, NostrFilter } from '@nostrify/nostrify';

const ME = 'a'.repeat(64);
let stored: NostrEvent[] = [];
const dOf = (e: NostrEvent) => e.tags.find(([name]) => name === 'd')?.[1];
const query = vi.fn(async (filters: NostrFilter[]) =>
  stored.filter((e) =>
    filters.some((f) => f.kinds?.includes(e.kind) && (e.kind !== 36669 || !f['#d'] || f['#d'].includes(dOf(e)!)))
  )
);
const publish = vi.fn();
const nostr = { query, event: publish };
vi.mock('@nostrify/react', () => ({ useNostr: () => ({ nostr }) }));
vi.mock('@unhead/react', () => ({ useHead: () => {} }));
const appContext = { config: { relayMetadata: { relays: [{ url: 'wss://a', read: true, write: true }], updatedAt: 0 } } };
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => appContext }));
const decrypt = vi.fn(async (_: string, text: string) => text.slice(3));
const user = { pubkey: ME, method: 'extension', signer: { nip44: { encrypt: vi.fn(), decrypt } } };
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user }) }));
vi.mock('@/hooks/useNip44Support', () => ({ useNip44Support: () => ({ supported: true }), cacheNip44Support: vi.fn() }));
const settings = { celebratedMilestones: [] };
vi.mock('@/hooks/useAppSettings', () => ({ useAppSettings: () => ({ settings, updateSettings: vi.fn(), isLoading: false }) }));
vi.mock('@/components/auth/LoginArea', () => ({ LoginArea: () => null }));
vi.mock('@/components/auth/LoginDialog', () => ({ default: () => null }));
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('@/components/CommunitySection', () => ({ CommunitySection: () => null }));
vi.mock('@/components/GratitudeGiftModal', () => ({ GratitudeGiftModal: () => null }));
vi.mock('@/components/MilestoneCelebrationDialog', () => ({ MilestoneCelebrationDialog: () => null }));
vi.mock('@/components/StreakBadge', () => ({ StreakBadge: () => null }));
vi.mock('@/components/GratitudeVine', () => ({ GratitudeVine: () => null }));
vi.mock('@/components/TodayTeachingCard', () => ({ TodayTeachingCard: () => null }));
vi.mock('@/components/TodayHero', () => ({ TodayHero: ({ day }: { day: { dateString: string } }) => <p>Today is {day.dateString}</p> }));

import Index from './Index';

function entry(d: string, content = `words of ${d}`, extraTags: string[][] = []): NostrEvent {
  return {
    id: `entry-${d}`, pubkey: ME, kind: 36669, created_at: 1000, content, sig: 's',
    tags: [['d', d], ['day', '1'], ['published_at', '1000'], ...extraTags],
  };
}
function deletion(d: string): NostrEvent {
  return { id: `deletion-${d}`, pubkey: ME, kind: 5, created_at: 2000, content: '', sig: 's', tags: [['a', `36669:${ME}:${d}`]] };
}

/** The dates on the cards of Past Reflections, in order. */
const cards = () => screen.queryAllByText(/^(?!Day)[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/).map((e) => e.textContent);

async function openCalendar(now: string) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>
  );
  render(<Index />, { wrapper });
  await screen.findByText('Past Reflections');
}

beforeEach(() => {
  localStorage.clear();
  stored = [];
  vi.clearAllMocks();
  window.scrollTo = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Past Reflections on January 1', () => {
  const NEW_YEAR = '2027-01-01T09:00:00';

  it("lists last year's entries, newest first and with their year", async () => {
    stored = [entry('2026-06-13'), entry('2026-12-31'), entry('2026-12-02')];
    await openCalendar(NEW_YEAR);
    expect(screen.getByText('Today is 2027-01-01')).toBeInTheDocument();
    expect(cards()).toEqual(['Dec 31, 2026', 'Dec 2, 2026', 'Jun 13, 2026']);
  });

  it('opens one in the read-only day window', async () => {
    stored = [entry('2026-12-30'), entry('2026-12-31', 'CT:my private words', [['encrypted', 'nip44']])];
    await openCalendar(NEW_YEAR);
    fireEvent.click(screen.getByText('Dec 31, 2026'));
    const day = within(await screen.findByRole('dialog'));
    expect(await day.findByText('my private words')).toBeInTheDocument();
    expect(day.getByText(/^Day 365 of 365 · Thursday, December 31$/)).toBeInTheDocument();
    expect(day.getByText('Your Reflection')).toBeInTheDocument();
    expect(day.getByText('Private')).toBeInTheDocument();
    expect(day.queryByRole('textbox')).not.toBeInTheDocument();
    expect(day.queryByRole('button', { name: /save|share|edit|visibility/i })).not.toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });

  it('goes back further than one year, also when two years share a day number', async () => {
    const warned = vi.spyOn(console, 'error');
    stored = [entry('2025-12-31'), entry('2026-12-31'), entry('2025-03-01')];
    await openCalendar(NEW_YEAR);
    expect(cards()).toEqual(['Dec 31, 2026', 'Dec 31, 2025', 'Mar 1, 2025']);
    // React warns here when two cards have the same key.
    expect(warned.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    warned.mockRestore();
    fireEvent.click(screen.getByText('Dec 31, 2025'));
    expect(await screen.findByText('words of 2025-12-31')).toBeInTheDocument();
  });

  it('keeps a deleted entry hidden', async () => {
    stored = [entry('2026-12-30'), entry('2026-12-31'), deletion('2026-12-31')];
    await openCalendar(NEW_YEAR);
    expect(cards()).toEqual(['Dec 30, 2026']);
  });

  it('shows no cards when there are no entries', async () => {
    await openCalendar(NEW_YEAR);
    await waitFor(() => expect(query).toHaveBeenCalled());
    expect(cards()).toEqual([]);
  });

  it('leaves out later years and dates that do not exist', async () => {
    stored = [entry('2028-01-01'), entry('2026-02-30'), entry('2026-02-28')];
    await openCalendar(NEW_YEAR);
    expect(cards()).toEqual(['Feb 28, 2026']);
  });
});

it("keeps every past day of this year first, without a year, then earlier days with an entry", async () => {
  stored = [entry('2026-12-31'), entry('2027-01-02')];
  await openCalendar('2027-01-04T09:00:00');
  expect(cards()).toEqual(['Jan 3', 'Jan 2', 'Jan 1', 'Dec 31, 2026']);
});
