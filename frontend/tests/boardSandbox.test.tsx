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

  it('supports mixed jail, capture, HOME_META real victory, 3rd jail attempt, urgent timer, and mid-match rival disconnect scenarios', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const { container } = render(<BoardSandbox />);
    act(() => {
      vi.advanceTimersByTime(10);
    });

    // 1. Salida mixta (1-2 cárcel)
    fireEvent.click(
      screen.getByRole('button', { name: /salida mixta \(1-2 cárcel\)/i }),
    );
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(
      screen.getByText(/o mueve una ficha y toca la cárcel para sacar 1/i),
    ).toBeInTheDocument();

    // 2. Captura en pista (suma 9 captura ficha azul en TRACK_14)
    fireEvent.click(screen.getByRole('button', { name: /captura en pista/i }));
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    const redAt05 = container.querySelector(
      '[data-token-color="RED"][data-token-node="TRACK_05"]',
    );
    expect(redAt05).not.toBeNull();
    fireEvent.click(redAt05!);
    const captureTarget = container.querySelector(
      '[data-valid-target="true"][data-node-id="TRACK_14"]',
    );
    expect(captureTarget).not.toBeNull();
    fireEvent.click(captureTarget!);
    expect(
      container.querySelector(
        '[data-token-color="BLUE"][data-token-node="JAIL_BLUE"]',
      ),
    ).not.toBeNull();

    // 3. Pasillo y META -> victoria real en modal centrado
    fireEvent.click(screen.getByRole('button', { name: /pasillo y meta/i }));
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    const redInHome = container.querySelector(
      '[data-token-color="RED"][data-token-node="HOME_RED_3"]',
    );
    expect(redInHome).not.toBeNull();
    fireEvent.click(redInHome!);
    const metaTarget = container.querySelector(
      '[data-valid-target="true"][data-node-id="META"]',
    );
    expect(metaTarget).not.toBeNull();
    fireEvent.click(metaTarget!);
    expect(
      screen.getByRole('dialog', { name: /resultado de la partida/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /victoria de ana/i }),
    ).toBeInTheDocument();

    // 4. 3er intento en cárcel fallido
    fireEvent.click(
      screen.getByRole('button', { name: /3er intento en cárcel/i }),
    );
    expect(screen.getByText(/1 intentos restantes/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(screen.getByText(/turno de luis/i)).toBeInTheDocument();
    expect(container.querySelectorAll('[data-die-value]').length).toBeGreaterThanOrEqual(2);

    // 5. Reloj urgente (12s -> <=10s)
    fireEvent.click(screen.getByRole('button', { name: /reloj urgente \(12s\)/i }));
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole('timer')).toHaveAttribute('data-timer-urgent', 'true');

    // 6. Desconectar rival en partida activa retira sus fichas del tablero
    fireEvent.click(
      screen.getByRole('button', { name: /partida con fichas en pista/i }),
    );
    expect(
      container.querySelectorAll('[data-token-color="GREEN"]').length,
    ).toBe(4);
    fireEvent.click(screen.getByRole('button', { name: /desconectar rival/i }));
    expect(
      container.querySelectorAll('[data-token-color="GREEN"]').length,
    ).toBe(0);
  });
});
