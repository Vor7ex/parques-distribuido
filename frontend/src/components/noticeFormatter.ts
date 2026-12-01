import { BOARD_LAYOUT } from '../contracts/boardLayout';
import type { NodeId } from '../contracts/events';

interface NodePhrases {
  at: string;
  to: string;
  from: string;
  bare: string;
}

function describeNode(nodeId: string): NodePhrases {
  if (nodeId.startsWith('HOME_')) {
    return {
      at: 'en el pasillo de meta',
      to: 'al pasillo de meta',
      from: 'desde el pasillo de meta',
      bare: 'el pasillo de meta',
    };
  }
  if (nodeId.startsWith('JAIL_')) {
    return {
      at: 'en la cárcel',
      to: 'a la cárcel',
      from: 'desde la cárcel',
      bare: 'la cárcel',
    };
  }
  const layout = BOARD_LAYOUT[nodeId as NodeId];
  if (layout?.kind === 'SALIDA') {
    return {
      at: 'en la Salida',
      to: 'a la Salida',
      from: 'desde la Salida',
      bare: 'la Salida',
    };
  }
  if (layout?.kind === 'SEGURO') {
    return {
      at: 'en un Seguro',
      to: 'a un Seguro',
      from: 'desde un Seguro',
      bare: 'un Seguro',
    };
  }
  return {
    at: 'en el tablero',
    to: 'en el tablero',
    from: 'del tablero',
    bare: 'el tablero',
  };
}

const NODE_ID_SOURCE =
  'TRACK_\\d{2}|HOME_(?:RED|YELLOW|BLUE|GREEN)_\\d|JAIL_(?:RED|YELLOW|BLUE|GREEN)';

const PREPOSITION_NODE_RE = new RegExp(
  `\\b(a|hacia|en|desde)\\s+(${NODE_ID_SOURCE})\\b`,
  'gi',
);
const BARE_NODE_RE = new RegExp(`\\b(${NODE_ID_SOURCE})\\b`, 'gi');
const TOKEN_HASH_RE = /\b(ficha)\s*#\d+\b/gi;

export function formatFriendlyNotice(rawText: string): string {
  const withoutTokenNumbers = rawText.replace(TOKEN_HASH_RE, 'una ficha');
  const withPrepositions = withoutTokenNumbers.replace(
    PREPOSITION_NODE_RE,
    (_match, rawPrep: string, rawNodeId: string) => {
      const phrases = describeNode(rawNodeId.toUpperCase());
      const prep = rawPrep.toLowerCase();
      if (prep === 'en') {
        return phrases.at;
      }
      if (prep === 'desde') {
        return phrases.from;
      }
      return phrases.to;
    },
  );
  return withPrepositions
    .replace(BARE_NODE_RE, (_match, rawNodeId: string) => {
      return describeNode(rawNodeId.toUpperCase()).bare;
    })
    .replace(/\s{2,}/g, ' ')
    .trim();
}
