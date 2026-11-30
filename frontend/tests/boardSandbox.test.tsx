import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardSandbox } from '../src/components/BoardSandbox';

describe('components/BoardSandbox', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('supports full turn flow with pairs, 3-pair crowning, automatic rivals, 4-color control, and victory', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const { container } = render(<BoardSandbox />);

    act(() => {
      vi.advanceTimersByTime(10);
    });

    expect(
      screen.getByRole('img', { name: /tablero de parqués distribuido/i }),
    ).toBeInTheDocument();

    // Activar pares forzados y sacar manualmente las 4 fichas de cárcel haciendo clic en la cárcel (1er par)
    fireEvent.click(
      screen.getByRole('button', { name: /forzar pares: desactivado/i }),
    );
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(
      screen.getByText(/¡sacaste par! saca tus fichas de la cárcel para empezar/i),
    ).toBeInTheDocument();
    const jailTarget = container.querySelector('[data-jail-exit-target="true"]');
    expect(jailTarget).not.toBeNull();
    fireEvent.click(jailTarget!);

    // Conserva el turno tras sacar de cárcel; lanza 2do par y mueve ficha
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    fireEvent.click(screen.getByRole('button', { name: /ficha 1 rojo/i }));
    const validTargets = container.querySelectorAll('[data-valid-target="true"]');
    expect(validTargets.length).toBeGreaterThan(0);
    fireEvent.click(validTargets[0]!);

    // 3er par consecutivo -> coronar ficha haciendo clic en la ficha sobre el tablero -> pasa turno a Luis
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    fireEvent.click(screen.getByRole('button', { name: /coronar ficha 1 rojo/i }));

    expect(screen.getByText(/turno de luis/i)).toBeInTheDocument();

    // En modo "Rivales automáticos", Luis tira y luego libera sus 4 fichas por par forzado
    act(() => {
      vi.advanceTimersByTime(1750);
    });
    expect(screen.getByText(/1 pares seguidos/i)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(
      container.querySelectorAll(
        '[data-token-color="YELLOW"][data-token-node="TRACK_17"]',
      ),
    ).toHaveLength(4);

    // Cambiar a "Control: los 4 colores" para controlar manualmente a Luis
    fireEvent.click(
      screen.getByRole('button', { name: /control: rivales automáticos/i }),
    );
    expect(
      screen.getByRole('button', { name: /lanzar dados/i }),
    ).toBeEnabled();

    // Probar pantalla de victoria y regreso a sala
    fireEvent.click(screen.getByRole('button', { name: /victoria \(meta\)/i }));
    expect(
      screen.getByRole('heading', { name: /victoria de luis/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /volver a la sala/i }));
    expect(
      screen.getByRole('heading', { name: /sala de espera/i }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /partida con fichas en pista/i }),
    );
    expect(
      screen.getByRole('img', { name: /tablero de parqués distribuido/i }),
    ).toBeInTheDocument();
  });
});
