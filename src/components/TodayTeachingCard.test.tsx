import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __setTeachingsForTest, getTeachings, type Teaching } from '@/lib/teachingUtils';
import { TodayTeachingCard } from './TodayTeachingCard';

vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useCurrentUser', () => ({ useCurrentUser: () => ({ user: undefined }) }));
vi.mock('@/hooks/useAppContext', () => ({ useAppContext: () => ({ config: { teachingPreferences: undefined } }) }));
vi.mock('@/components/SettingsModal', () => ({ SettingsModal: () => null }));

const verified = (t: Teaching): Teaching => ({
  ...t,
  scripture: 'Meditations VII.73',
  scriptureQuote: 'A synthetic passage for the test',
  quoteSource: {
    work: 'Meditations',
    author: 'Marcus Aurelius',
    tradition: t.tradition,
    reference: 'VII.73',
    edition: 'The Thoughts of the Emperor Marcus Aurelius Antoninus',
    translator: 'George Long',
    year: 1862,
    rightsBasis: 'public-domain-us',
    url: 'https://www.gutenberg.org/ebooks/15877',
  },
  verification: { status: 'verified', note: '' },
});

const renderCard = () => render(<MemoryRouter><TodayTeachingCard dayOfYear={10} year={2026} /></MemoryRouter>);

describe('TodayTeachingCard (Daily Readers)', () => {
  afterEach(() => __setTeachingsForTest(undefined));

  it('is labelled Daily Readers and shows the passage and its attribution, with no commentary', () => {
    __setTeachingsForTest(getTeachings().map(verified));
    renderCard();
    expect(screen.getByText('Daily Readers')).toBeInTheDocument();
    expect(screen.queryByText(/Today's Teaching/)).toBeNull();
    expect(screen.getByText('"A synthetic passage for the test"')).toBeInTheDocument();
    expect(screen.getByText(/Marcus Aurelius, Meditations VII\.73 \(George Long, 1862\)/)).toBeInTheDocument();
  });

  it('renders nothing on a day whose tradition has no verified Reader', () => {
    const flagged = getTeachings().map((t) => ({ ...t, scriptureQuote: undefined, verification: { status: 'flagged' as const, note: 'x' } }));
    __setTeachingsForTest(flagged);
    const { container } = renderCard();
    expect(container).toBeEmptyDOMElement();
  });
});
