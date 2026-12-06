/**
 * /privacy shows the policy copy from section 3 of the TestFlight decision
 * packet (OUTBOX/GRATEFUL_DAY_TESTFLIGHT_DECISION_PACKET_2026_12_05.md),
 * word for word, with visible placeholders for the contact and the effective
 * date (Chief P318). The expected text below was extracted from the packet's
 * blockquote with markdown stripped; the only substitution is the contact
 * placeholder Chief asked for. If the approved copy changes, change both.
 */
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import Privacy from './Privacy';

vi.mock('@unhead/react', () => ({ useHead: () => {} }));

const EXPECTED =
  "Grateful Day for iPhone: Privacy Policy Effective [date of publication] Grateful Day is a gratitude journal. This policy explains what happens to what you write. What stays on your iPhone. Your journal is stored on your iPhone, protected by iOS data protection. Your Reading Preferences are saved in the app on your iPhone. Grateful Day never sends them to us or to relays, but they can be included in your iCloud or computer backup of your iPhone. \"Remove account and local data\" clears them. Without an account, Reset returns them to the default, and deleting the app removes them. If you connect an account. Your account is a Nostr key, created or imported by you. It's kept in the iPhone Keychain. If you choose, it's also kept in iCloud Keychain as a backup. We don't run accounts, servers or relays. When you connect, the app reads your journal from Nostr relays, which are servers run by other people. After you accept the \"What's private in your journal\" screen, it also saves your entries to them automatically. Private reflections are encrypted with your key before they leave your iPhone. Relays can still see your public key, which days you wrote on, when you saved or edited, roughly how long an entry is, and your IP address. Days you've made public (for example on the web), and notes you choose to share publicly, are readable by anyone. Others can copy and keep them. If you edit a public day on your iPhone, the edit is saved publicly too. Sharing publicly. A private reflection is never shared publicly unless you tap \"Share publicly…\", review the exact text and the account it will post from, and confirm. Sharing posts a separate public note. Your journal entry doesn't change. What we don't do. No advertising, no analytics, no tracking, and no selling or sharing of data. We don't receive your journal. Deleting. If your account is connected, deleting a journal entry also asks your relays to delete it. Relays may keep copies. Public notes you've shared stay on relays after you delete the reflection or remove your account. \"Remove account and local data\" removes your key and journal from this iPhone. It doesn't erase copies on relays. A key backup in iCloud Keychain is kept unless you also choose to delete it. How long relays keep data is up to each relay. To stop sending data, sign out or remove your account from the app. Changes. If this policy changes, we'll update this page and its date. Contact. [CONTACT — Seth to provide]";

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

  it('shows visible placeholders and no invented contact', () => {
    const { container } = renderAt('/privacy');
    const text = policyText(container);
    expect(text).toContain('Effective [date of publication]');
    expect(text).toContain('Contact. [CONTACT — Seth to provide]');
    expect(text).not.toMatch(/@|mailto:/);
  });
});
