import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NostrEvent } from '@nostrify/nostrify';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const removeLogin = vi.fn();
const account = (pubkey: string) => ({ id: `login-${pubkey[0]}`, pubkey, metadata: { name: pubkey[0] } });
vi.mock('@/hooks/useLoggedInAccounts', () => ({
  useLoggedInAccounts: () => ({ currentUser: account(ME), otherUsers: [account(OTHER)], setLogin: vi.fn(), removeLogin }),
}));
vi.mock('@/components/WalletModal', () => ({ WalletModal: () => null }));
vi.mock('@/components/SettingsModal', () => ({ SettingsModal: () => null }));

import { addDayChange, resetDayOutbox, stopDayChange } from '@/lib/dayOutbox';
import { AccountSwitcher } from './AccountSwitcher';

const event = (d: string, pubkey = ME): NostrEvent => ({
  id: `save-${d}`, pubkey, kind: 36669, created_at: 100, content: 'private words', sig: 's', tags: [['d', d]],
});
const wait = (d: string, { pubkey = ME, basePublic = false } = {}) =>
  addDayChange(pubkey, d, { event: event(d, pubkey), kind: 'private', base: null, known: [], basePublic });

async function logOut() {
  render(<AccountSwitcher onAddAccountClick={() => {}} />);
  fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Log out' }));
}
const notice = () => screen.getByRole('alertdialog', { name: 'Log out now?' });

beforeEach(() => {
  localStorage.clear();
  resetDayOutbox();
  vi.clearAllMocks();
});

describe('logging out', () => {
  it('asks nothing when nothing is waiting, for this account', async () => {
    wait('2026-06-13', { pubkey: OTHER });
    await logOut();
    expect(removeLogin).toHaveBeenCalledWith('login-a');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('nor for a day that needs a choice: its line is back after logging in', async () => {
    wait('2026-06-13');
    stopDayChange(ME, '2026-06-13', 'save-2026-06-13', event('2026-06-13'));
    await logOut();
    expect(removeLogin).toHaveBeenCalledTimes(1);
  });

  it('warns about a day that is still being sent; staying changes nothing', async () => {
    wait('2026-06-13', { basePublic: true });
    await logOut();
    expect(notice()).toHaveTextContent(
      '1 day is still being sent. Sending stops when you log out, and continues when you log back in on this browser. An older public version may still be visible.'
    );
    expect(notice()).not.toHaveTextContent('private words');
    fireEvent.click(screen.getByRole('button', { name: 'Stay logged in' }));
    expect(removeLogin).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('logs out when asked to', async () => {
    wait('2026-06-13');
    wait('2026-06-14');
    await logOut();
    expect(notice()).toHaveTextContent('2 days are still being sent.');
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(removeLogin).toHaveBeenCalledWith('login-a');
  });
});
