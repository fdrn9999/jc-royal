import type { TableView } from '@jc/types';
import { createTranslator } from '@jc/ui';

// Short, so that three pots fit in one line under the board of a desktop table.
const tr = createTranslator({ ko: { main: '메인', side: '사이드 {n}' }, en: { main: 'Main', side: 'Side {n}' } });

/**
 * The main pot and the side pots in words, or null while there is one pot. The engine lists a pot for every level put
 * in, so a bet not yet answered makes levels of its own: those are left out. A side pot is one two or more players can
 * win and no player still betting has left to pay into.
 */
export function potsLine(s: TableView, locale: 'ko' | 'en', fmt: (amount: number) => string): string | null {
  const betting = s.seats.filter((x) => x.state === 'active').map((x) => x.seatIndex);
  const pots = (s.hand?.pots ?? []).filter((p, i) => i === 0 || (p.eligibleSeats.length > 1 && betting.every((x) => p.eligibleSeats.includes(x))));
  if (pots.length < 2) return null;
  const m = tr(locale);
  return pots.map((p, n) => `${n === 0 ? m('main') : m('side', { n })}: ${fmt(p.amount)}`).join(' · ');
}
