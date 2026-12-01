import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { formatFriendlyNotice } from '../src/components/noticeFormatter';
import { TurnNoticesPanel } from '../src/components/TurnNoticesPanel';
import type { NoticeEntry } from '../src/state/gameReducer';

describe('components/TurnNoticesPanel & formatFriendlyNotice', () => {
  it('replaces backend cell IDs and token numbers with friendly Spanish labels', () => {
    expect(formatFriendlyNotice('ana movió ficha #1 a TRACK_09.')).toBe(
      'ana movió una ficha en el tablero.',
    );
    expect(formatFriendlyNotice('luis movió ficha #2 a TRACK_07.')).toBe(
      'luis movió una ficha a un Seguro.',
    );
    expect(formatFriendlyNotice('sofia salió a TRACK_34.')).toBe(
      'sofia salió a la Salida.',
    );
    expect(formatFriendlyNotice('mateo avanzó a HOME_GREEN_3.')).toBe(
      'mateo avanzó al pasillo de meta.',
    );
    expect(formatFriendlyNotice('ficha enviada a JAIL_YELLOW.')).toBe(
      'ficha enviada a la cárcel.',
    );
  });

  it('starts collapsed and toggles friendly notices ordered from newest to oldest', () => {
    const notices: NoticeEntry[] = [
      { id: 'n-1', timestampMs: 100, text: 'Turno inicial para ana.' },
      { id: 'n-2', timestampMs: 200, text: 'ana movió ficha #1 a TRACK_09.' },
      {
        id: 'n-3',
        timestampMs: 300,
        text: 'carlos se desconectó; sus fichas fueron retiradas.',
      },
    ];

    render(<TurnNoticesPanel notices={notices} />);

    const toggle = screen.getByRole('button', { name: /bitácora de partida/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Desconexión')).toBeInTheDocument();
    expect(
      screen.queryByRole('list', { name: /eventos recientes de la partida/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const items = screen.getAllByRole('listitem');
    expect(items.map((el) => el.textContent)).toEqual([
      'carlos se desconectó; sus fichas fueron retiradas.',
      'ana movió una ficha en el tablero.',
      'Turno inicial para ana.',
    ]);
    expect(screen.queryByText(/TRACK_09|#1/i)).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('list', { name: /eventos recientes de la partida/i }),
    ).not.toBeInTheDocument();
  });

  it('shows empty state cleanly when expanded without notices', () => {
    render(<TurnNoticesPanel notices={[]} />);

    fireEvent.click(
      screen.getByRole('button', { name: /bitácora de partida/i }),
    );
    expect(
      screen.getByText(/sin eventos registrados todavía/i),
    ).toBeInTheDocument();
  });
});
