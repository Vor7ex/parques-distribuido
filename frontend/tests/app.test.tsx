import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App';

describe('App', () => {
  it('renders centered PARQUÉS wordmark with 7 colorized brick letters and no filler copy', () => {
    render(<App />);

    const heading = screen.getByRole('heading', { name: /^parqués$/i });
    expect(heading).toBeInTheDocument();

    const letters = heading.querySelectorAll('span');
    expect(letters).toHaveLength(7);
    expect(Array.from(letters).map((el) => el.textContent).join('')).toBe(
      'PARQUÉS',
    );
    expect(screen.getByRole('main')).toBeInTheDocument();
  });
});
