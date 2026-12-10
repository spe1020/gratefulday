import { Link } from 'react-router-dom';
import { useHead } from '@unhead/react';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { PRIVACY_CONTACT_EMAIL } from './Privacy';

/** Support page for Grateful Day for iPhone: the App Store Support URL. */
export default function Support() {
  useHead({
    title: 'Support - Grateful Day',
    meta: [
      {
        name: 'description',
        content: 'Get help with Grateful Day for iPhone.',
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
              <span className="text-lg font-medium text-foreground">Support</span>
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
          <h1 className="text-2xl sm:text-3xl font-semibold">Grateful Day for iPhone: Support</h1>

          <p>
            Questions, or something not working? Email{' '}
            <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="underline">
              {PRIVACY_CONTACT_EMAIL}
            </a>
            .
          </p>

          <p>Please don't send your secret key (it starts with "nsec"). We'll never ask for it.</p>

          <p>
            <Link to="/privacy" className="underline">
              Privacy Policy
            </Link>
          </p>
        </article>
      </main>
    </div>
  );
}
