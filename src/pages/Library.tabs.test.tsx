/**
 * Library tradition tabs on phones (Chief P288, Ship 325fbe79).
 *
 * A flex row with `justify-content: center` that overflows spills past its
 * left edge, where scrolling can't reach, so "All" was cut off at 320–430 px.
 * jsdom does no layout, so this pins the CSS that prevents it: the row must
 * not centre with justify-content, and must centre with auto margins instead,
 * which collapse to 0 when the row overflows. The 390 px behaviour itself is
 * checked in a real browser (see the PR body).
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import Library from './Library';

vi.mock('@unhead/react', () => ({ useHead: () => {} }));

describe('Library tradition tabs', () => {
  it('centre with auto margins, never justify-center, so an overflowing row can scroll back to "All"', () => {
    render(
      <MemoryRouter>
        <Library />
      </MemoryRouter>,
    );
    const row = screen.getByRole('tablist', { name: 'Tradition tabs' });
    const classes = row.className.split(/\s+/);
    expect(classes).not.toContain('justify-center');
    expect(classes).toContain('justify-start');
    expect(classes).toContain('[&>:first-child]:ml-auto');
    expect(classes).toContain('[&>:last-child]:mr-auto');
    expect(classes).toContain('overflow-x-auto');
    expect(row.firstElementChild).toBe(screen.getByRole('tab', { name: 'All traditions' }));
  });
});
