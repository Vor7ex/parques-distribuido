import type { CSSProperties } from 'react';
import type { PlayerColor } from '../contracts/events';

export interface ParquesTokenIconProps {
  color: PlayerColor | 'RED' | 'YELLOW' | 'BLUE' | 'GREEN';
  size?: number | string;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
}

const COLOR_SHADES: Record<
  PlayerColor,
  {
    main: string;
    dark: string;
    light: string;
    stroke: string;
    label: string;
  }
> = {
  RED: {
    main: '#e63946',
    dark: '#991b1b',
    light: '#ff858d',
    stroke: '#7f1d1d',
    label: 'Rojo',
  },
  YELLOW: {
    main: '#eab308',
    dark: '#a16207',
    light: '#fde047',
    stroke: '#854d0e',
    label: 'Amarillo',
  },
  BLUE: {
    main: '#2563eb',
    dark: '#1d4ed8',
    light: '#93c5fd',
    stroke: '#1e40af',
    label: 'Azul',
  },
  GREEN: {
    main: '#16a34a',
    dark: '#15803d',
    light: '#86efac',
    stroke: '#166534',
    label: 'Verde',
  },
};

export function ParquesTokenIcon({
  color,
  size = 24,
  className,
  style,
  ariaLabel,
}: ParquesTokenIconProps) {
  const shades = COLOR_SHADES[color] ?? COLOR_SHADES.RED;
  const id = `token-pawn-${color.toLowerCase()}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      role={ariaLabel ? 'img' : 'presentation'}
      aria-label={ariaLabel}
      aria-hidden={!ariaLabel}
      className={className}
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}
    >
      <defs>
        <radialGradient id={`${id}-head`} cx="34%" cy="28%" r="72%">
          <stop offset="0%" stopColor={shades.light} />
          <stop offset="42%" stopColor={shades.main} />
          <stop offset="100%" stopColor={shades.dark} />
        </radialGradient>
        <linearGradient id={`${id}-body`} x1="18%" y1="0%" x2="82%" y2="100%">
          <stop offset="0%" stopColor={shades.light} />
          <stop offset="36%" stopColor={shades.main} />
          <stop offset="100%" stopColor={shades.dark} />
        </linearGradient>
        <linearGradient id={`${id}-base`} x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor={shades.light} />
          <stop offset="48%" stopColor={shades.main} />
          <stop offset="100%" stopColor={shades.dark} />
        </linearGradient>
      </defs>

      {/* Sombra de apoyo en suelo */}
      <ellipse cx="24" cy="44" rx="15" ry="2.8" fill="#1e1915" opacity="0.22" />

      {/* Faldón inferior de la base */}
      <path
        d="M 9 38 C 9 36.5 15.5 35 24 35 C 32.5 35 39 36.5 39 38 L 39 40.5 C 39 42.8 32.5 44.2 24 44.2 C 15.5 44.2 9 42.8 9 40.5 Z"
        fill={shades.dark}
        stroke={shades.stroke}
        strokeWidth="1"
        strokeLinejoin="round"
      />

      {/* Superficie redondeada superior de la base */}
      <ellipse
        cx="24"
        cy="38"
        rx="15"
        ry="3.2"
        fill={`url(#${id}-base)`}
        stroke={shades.stroke}
        strokeWidth="1"
      />

      {/* Cuerpo cónico estilizado con curvatura hacia el cuello */}
      <path
        d="
          M 16.5 37
          C 18 34, 20.8 24.5, 21.2 18.5
          L 26.8 18.5
          C 27.2 24.5, 30 34, 31.5 37
          C 29 38.5, 19 38.5, 16.5 37 Z
        "
        fill={`url(#${id}-body)`}
        stroke={shades.stroke}
        strokeWidth="1"
        strokeLinejoin="round"
      />

      {/* Anillo / collar del cuello */}
      <ellipse
        cx="24"
        cy="18.2"
        rx="3.6"
        ry="1.1"
        fill={shades.main}
        stroke={shades.stroke}
        strokeWidth="0.85"
      />

      {/* Cabeza esférica (bola superior) */}
      <circle
        cx="24"
        cy="11.8"
        r="6.8"
        fill={`url(#${id}-head)`}
        stroke={shades.stroke}
        strokeWidth="1"
      />

      {/* Brillos especulares de plástico brillante (acabado realista de parqués) */}
      <ellipse
        cx="21.6"
        cy="9.4"
        rx="2.3"
        ry="1.4"
        transform="rotate(-28 21.6 9.4)"
        fill="#ffffff"
        opacity="0.75"
      />
      <circle cx="23.4" cy="11.2" r="0.7" fill="#ffffff" opacity="0.5" />

      {/* Reflejo vertical suave a lo largo del cuerpo */}
      <path
        d="M 21.8 19.8 C 21.5 24 19.5 31.5 18 35.5"
        stroke="#ffffff"
        strokeWidth="1.25"
        strokeLinecap="round"
        opacity="0.45"
      />

      {/* Reflejo en el borde de la base */}
      <path
        d="M 12 38.2 C 15 36.6 22 36.1 26 36.4"
        stroke="#ffffff"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.5"
      />
    </svg>
  );
}
