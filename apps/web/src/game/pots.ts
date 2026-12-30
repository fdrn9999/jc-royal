import type { TableView } from '@jc/types';
import type { MsgKey } from '../lib/i18n';

/**
 * The main pot and the side pots in words, or null while there is one pot. The engine lists a pot for every level put
 * in, so a bet not yet answered makes levels of its own: those are left out. A side pot is one two or more players can
 * win and no player still betting has left to pay into.
 */
export function potsLine(s: TableView, t: (key: MsgKey, vars?: Record<string, string | number>) => string, fmt: (amount: number) => string): string | null {
  const betting = s.seats.filter((x) => x.state === 'active').map((x) => x.seatIndex);
  const pots = (s.hand?.pots ?? []).filter((p, i) => i === 0 || (p.eligibleSeats.length > 1 && betting.every((x) => p.eligibleSeats.includes(x))));
  if (pots.length < 2) return null;
  return pots.map((p, n) => `${n === 0 ? t('replay.mainPot') : t('table.sidePot', { n })}: ${fmt(p.amount)}`).join(' · ');
}
