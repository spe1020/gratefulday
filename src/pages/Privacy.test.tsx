/**
 * /privacy shows the policy copy from section 3 of the TestFlight decision
 * packet (OUTBOX/GRATEFUL_DAY_TESTFLIGHT_DECISION_PACKET_2026_12_05.md),
 * word for word, with the replacement lines Seth approved in P338 (the
 * "Privacy copy check" section of
 * OUTBOX/GRATEFUL_DAY_ACCOUNT_DELETION_5_1_1_V_AND_PRIVACY_COPY_2026_12_05.md)
 * and the contact Seth gave in P355. The old-entries lines are from
 * OUTBOX/GRATEFUL_DAY_OLD_ENTRIES_COPY_2026_12_15.md, and the date is the day
 * they go live. The expected text below is the packet's blockquote with
 * markdown stripped and those lines applied. If the approved copy changes,
 * change both.
 */
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import Privacy from './Privacy';

vi.mock('@unhead/react', () => ({ useHead: () => {} }));

const EXPECTED =
  "Grateful Day for iPhone: Privacy Policy Effective December 17, 2026 Grateful Day is a gratitude journal. This policy explains what happens to what you write. What stays on your iPhone. Your journal is stored on your iPhone, protected by iOS data protection. Grateful Day excludes your journal from iCloud and computer backups of your iPhone. Your Reading Preferences are saved in the app on your iPhone. Grateful Day never sends them to us or to relays, but they can be included in your iCloud or computer backup of your iPhone. Delete account clears them. Without an account, Reset returns them to the default, and deleting the app removes them. If you connect an account. Your account is a Nostr key, created or imported by you. It's kept in the iPhone Keychain. If you choose, it's also kept in iCloud Keychain as a backup. We don't run accounts, servers or relays. When you connect, the app reads your journal from Nostr relays, which are servers run by other people. Your entries are saved to several relays, and relays can copy them to others. After you accept the \"What's private in your journal\" screen, it also saves your entries to them automatically. Private reflections are encrypted with your key before they leave your iPhone. Relays can still see your public key, which days you wrote on, when you saved or edited, roughly how long an entry is, and your IP address. Days you've made public (for example on the web), and notes you choose to share publicly, are readable by anyone. Others can copy and keep them. If you edit a public day on your iPhone, the edit is saved publicly too. Sharing publicly. A private reflection is never shared publicly unless you tap \"Share publicly…\", review the exact text and the account it will post from, and confirm. Sharing posts a separate public note. Your journal entry doesn't change. What we don't do. No advertising, no analytics, no tracking, and no selling or sharing of data. We don't receive your journal. Deleting. If your account is connected, deleting a journal entry also asks your relays to delete it. Relays may keep copies. \"Delete account\" deletes your key from this iPhone, the backups of it in iCloud Keychain that this iPhone can see, and your journal on this iPhone. If iCloud Keychain is off on this iPhone, a backup on your other Apple devices can remain. We don't run relays, so we can't delete what's on them. Private reflections left on relays are encrypted. Without your key, no one can open them. If you saved your key elsewhere, or use it on the web or in another app, your account still works there, with any of your journal that relays still have. Public days and notes you've shared may stay on relays, and others may have copied them. How long relays keep data is up to each relay. To stop sending data, sign out or delete your account. Changes. If this policy changes, we'll update this page and its date. Contact. support@zap.cooking";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/privacy" element={<Privacy />} />
      </Routes>
    </MemoryRouter>,
  );
}

function policyText(container: HTMLElement): string {
  const article = container.querySelector('article');
  if (!article) throw new Error('no article');
  // Join block elements with spaces, then collapse whitespace.
  const parts = Array.from(article.querySelectorAll('h1, p, li')).map((el) =>
    (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );
  return parts.join(' ');
}

describe('Privacy page', () => {
  it('shows the decision packet copy word for word', () => {
    const { container } = renderAt('/privacy');
    expect(policyText(container)).toBe(EXPECTED);
  });

  it('has no placeholders left, and links the contact address', () => {
    const { container } = renderAt('/privacy');
    const text = policyText(container);
    expect(text).not.toMatch(/\[|\]|Seth|placeholder/i);
    expect(text).toContain('Effective December 17, 2026');
    const link = container.querySelector('article a[href^="mailto:"]');
    expect(link?.getAttribute('href')).toBe('mailto:support@zap.cooking');
    expect(link?.textContent).toBe('support@zap.cooking');
  });
});
