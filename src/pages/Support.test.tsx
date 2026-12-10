import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import Support from './Support';

vi.mock('@unhead/react', () => ({ useHead: () => {} }));

describe('Support page', () => {
  it('shows the support address as a mail link, and links to the privacy policy', () => {
    render(
      <MemoryRouter>
        <Support />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'support@zap.cooking' })).toHaveAttribute(
      'href',
      'mailto:support@zap.cooking',
    );
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  });
});
