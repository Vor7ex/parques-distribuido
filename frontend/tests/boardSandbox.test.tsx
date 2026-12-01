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

    // Activar pares forzados y sacar manualmente las 4 fichas de cárcel (1er par de salida: NO cuenta para coronar)
    fireEvent.click(
      screen.getByRole('button', { name: /forzar pares: desactivado/i }),
    );
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(
      screen.getByText(/¡sacaste par! saca tus fichas de la cárcel para empezar/i),
    ).toBeInTheDocument();
    // El primer par para salir de la cárcel no cuenta para la racha de pares
    expect(screen.queryByText(/pares seguidos/i)).not.toBeInTheDocument();

    const jailTarget = container.querySelector('[data-jail-exit-target="true"]');
    expect(jailTarget).not.toBeNull();
    fireEvent.click(jailTarget!);

    // 1er par con fichas en juego en el tablero (acumula 1 par)
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(screen.getByText(/1 pares seguidos/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ficha 1 rojo/i }));
    const validTargets1 = container.querySelectorAll('[data-valid-target="true"]');
    expect(validTargets1.length).toBeGreaterThan(0);
    fireEvent.click(validTargets1[0]!);

    // 2do par con fichas en juego en el tablero (acumula 2 pares)
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(screen.getByText(/2 pares seguidos/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ficha 1 rojo/i }));
    const validTargets2 = container.querySelectorAll('[data-valid-target="true"]');
    expect(validTargets2.length).toBeGreaterThan(0);
    fireEvent.click(validTargets2[0]!);

    // 3er par con fichas en juego -> activa coronación al cielo (WAIT_CROWN_CHOICE)
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    fireEvent.click(screen.getByRole('button', { name: /coronar ficha 1 rojo/i }));

    // Con la regla de 3 pares: Ana conserva el turno ("Tu turno") y el contador de pares se reinicia a 0
    expect(screen.getByText(/tu turno/i)).toBeInTheDocument();
    expect(screen.queryByText(/3 pares seguidos/i)).not.toBeInTheDocument();

    // 4to par acumulado (1er par del nuevo ciclo tras coronar): Ana sigue jugando
    fireEvent.click(screen.getByRole('button', { name: /lanzar dados/i }));
    expect(screen.getByText(/1 pares seguidos/i)).toBeInTheDocument();

    // Cambiar a "Control: los 4 colores"
    fireEvent.click(
      screen.getByRole('button', { name: /control: rivales automáticos/i }),
    );
    expect(
      screen.getByRole('button', { name: /control: los 4 colores/i }),
    ).toBeInTheDocument();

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

  it('seeds mock stats data in BoardSandbox for inspecting StatsModal from lobby', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    render(<BoardSandbox />);
    act(() => {
      vi.advanceTimersByTime(10);
    });

    fireEvent.click(screen.getByRole('button', { name: /victoria \(meta\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /volver a la sala/i }));
    fireEvent.click(screen.getByRole('button', { name: /estadísticas/i }));

    expect(
      screen.getByRole('dialog', { name: /estadísticas/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Victoria')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('tab', { name: /clasificación y jugadores/i }),
    );
    expect(screen.getByRole('button', { name: 'carlos' })).toBeInTheDocument();
  });
});
