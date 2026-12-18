import { Link } from 'react-router-dom';
import { useHead } from '@unhead/react';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';

/**
 * Privacy policy for Grateful Day for iPhone (Chief P318).
 *
 * The copy is section 3 of OUTBOX/GRATEFUL_DAY_TESTFLIGHT_DECISION_PACKET_2026_12_05.md,
 * word for word, with the replacement lines Seth approved in P338 (the
 * "Privacy copy check" section of
 * OUTBOX/GRATEFUL_DAY_ACCOUNT_DELETION_5_1_1_V_AND_PRIVACY_COPY_2026_12_05.md).
 * Contact from Seth (P355). The old-entries lines under "Deleting" are from
 * OUTBOX/GRATEFUL_DAY_OLD_ENTRIES_COPY_2026_12_15.md, approved by Seth. The
 * effective date is the day the latest change goes live. Don't edit the copy here
 * without a matching change to the approved text.
 */
export const PRIVACY_CONTACT_EMAIL = 'support@zap.cooking';
export const PRIVACY_EFFECTIVE_DATE = 'December 17, 2026';

export default function Privacy() {
  useHead({
    title: 'Privacy Policy - Grateful Day',
    meta: [
      {
        name: 'description',
        content: 'Grateful Day for iPhone: what happens to what you write.',
      },
    ],
  });

  return (
    <div className="min-h-screen bg-gradient-to-br from-amber-50 via-orange-50 to-rose-50 dark:from-gray-900 dark:via-gray-900 dark:to-gray-900">
      <header className="border-b border-amber-200 dark:border-gray-800 bg-white dark:bg-gray-950 backdrop-blur-md sticky top-0 z-[100]">
        <div className="container mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-[72px] sm:h-[80px] min-h-[44px]">
            <Link to="/" className="flex items-center gap-3 min-h-[44px]">
              <Logo showText={false} size="sm" variant="mark" className="flex-shrink-0" />
              <span className="text-lg font-medium text-foreground">Privacy</span>
            </Link>
            <Link to="/">
              <Button
                variant="ghost"
                size="sm"
                className="text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/30 min-h-[44px] min-w-[44px]"
              >
                Back to Calendar
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 max-w-3xl">
        <article className="space-y-5 text-foreground leading-relaxed">
          <h1 className="text-2xl sm:text-3xl font-semibold">Grateful Day for iPhone: Privacy Policy</h1>
          <p className="text-sm text-muted-foreground">Effective {PRIVACY_EFFECTIVE_DATE}</p>

          <p>Grateful Day is a gratitude journal. This policy explains what happens to what you write.</p>

          <p>
            <strong>What stays on your iPhone.</strong> Your journal is stored on your iPhone, protected by iOS
            data protection. Grateful Day excludes your journal from iCloud and computer backups of your iPhone.
            Your Reading Preferences are saved in the app on your iPhone. Grateful Day never sends
            them to us or to relays, but they can be included in your iCloud or computer backup of your iPhone.
            Delete account clears them. Without an account, Reset returns them to the default, and
            deleting the app removes them.
          </p>

          <p>
            <strong>If you connect an account.</strong> Your account is a Nostr key, created or imported by you.
            It's kept in the iPhone Keychain. If you choose, it's also kept in iCloud Keychain as a backup. We don't
            run accounts, servers or relays. When you connect, the app reads your journal from Nostr relays, which
            are servers run by other people. Your entries are saved to several relays, and relays can copy them to
            others. After you accept the "What's private in your journal" screen, it also
            saves your entries to them automatically.
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>
              Private reflections are encrypted with your key before they leave your iPhone. Relays can still see
              your public key, which days you wrote on, when you saved or edited, roughly how long an entry is, and
              your IP address.
            </li>
            <li>
              Days you've made public (for example on the web), and notes you choose to share publicly, are readable
              by anyone. Others can copy and keep them. If you edit a public day on your iPhone, the edit is saved
              publicly too.
            </li>
          </ul>

          <p>
            <strong>Sharing publicly.</strong> A private reflection is never shared publicly unless you tap "Share
            publicly…", review the exact text and the account it will post from, and confirm. Sharing posts a
            separate public note. Your journal entry doesn't change.
          </p>

          <p>
            <strong>What we don't do.</strong> No advertising, no analytics, no tracking, and no selling or sharing
            of data. We don't receive your journal.
          </p>

          <p>
            <strong>Deleting.</strong>
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>
              If your account is connected, deleting a journal entry also asks your relays to delete it. Relays may
              keep copies.
            </li>
            <li>
              "Delete account" deletes your key from this iPhone, the backups of it in iCloud Keychain that this
              iPhone can see, and your journal on this iPhone. If iCloud Keychain is off on this iPhone, a backup on
              your other Apple devices can remain. We don't run relays, so we can't delete what's on them.
            </li>
            <li>
              Private reflections left on relays are encrypted. Without your key, no one can open them. If you saved
              your key elsewhere, or use it on the web or in another app, your account still works there, with any of
              your journal that relays still have.
            </li>
            <li>Public days and notes you've shared may stay on relays, and others may have copied them.</li>
            <li>How long relays keep data is up to each relay.</li>
            <li>To stop sending data, sign out or delete your account.</li>
          </ul>

          <p>
            <strong>Changes.</strong> If this policy changes, we'll update this page and its date.
          </p>

          <p>
            <strong>Contact.</strong>{' '}
            <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="underline">
              {PRIVACY_CONTACT_EMAIL}
            </a>
          </p>
        </article>
      </main>
    </div>
  );
}
