/**
 * A big pot's moment (victory.ts 'big'), from the banner's appearance (T = 0): a short gold light around the banner
 * and gold confetti thrown up from it (from T+100 ms), falling, turning and slowing, both faded by T+1500 ms and gone
 * (unmounted) by VICTORY_MS. CSS only, transform and opacity, run by the compositor: nothing of the table is drawn again
 * for it, and it takes no tap. Gone as well with the next hand or leaving the page (its key and owner); never under
 * reduced motion, nor for a result found settled (TableScene). Less of it on a phone.
 */
import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';

/** From the banner's appearance to the last of the moment gone. */
export const VICTORY_MS = 2000;
/** The fewest of VICTORY_MS the moment is pressed into, when the next hand is due sooner. */
const MIN_PACE = 0.5;

/**
 * How much of its time the moment takes (1: all of it): pressed into the `room` ms left before the next deal, so it
 * never holds the next hand (null: no deal due).
 */
export function victoryPace(room: number | null): number {
  if (room === null || !Number.isFinite(room)) return 1;
  return Math.max(MIN_PACE, Math.min(1, room / VICTORY_MS));
}

/** Mostly gold, a little champagne and white. */
const COLORS = ['#e6c56b', '#f3d98b', '#c9a14a', '#e6c56b', '#f6e7bd', '#fffdf5'];

export interface Piece {
  /** Where it ends across, in px from the banner's middle. */
  dx: number;
  /** How high it is thrown, in px (negative: up). */
  up: number;
  /** Where it falls to, in px below the banner. */
  down: number;
  /** Its turn by the end, in degrees. */
  rot: number;
  /** In ms, from T = 0. */
  delay: number;
  dur: number;
  w: number;
  h: number;
  color: string;
}

/**
 * `n` pieces thrown from the banner across a table `width` × `height`, the last faded by T+1500 ms. `rand`: 0 ≤ x < 1
 * (Math.random; a fixed one in tests).
 */
export function confettiPieces(n: number, width: number, height: number, rand: () => number = Math.random): Piece[] {
  const reach = Math.min(width, 760) * 0.42;
  const size = width < 640 ? 0.75 : 1;
  return Array.from({ length: n }, (_, i) => {
    const side = i % 2 ? 1 : -1;
    const delay = 100 + Math.round(rand() * 120);
    return {
      dx: Math.round(side * reach * (0.15 + 0.85 * rand())),
      up: -Math.round(height * (0.12 + 0.2 * rand())),
      down: Math.round(height * (0.18 + 0.22 * rand())),
      rot: Math.round((rand() * 2 - 1) * 540),
      delay,
      dur: Math.round(1000 + rand() * (1400 - 1000 - (delay - 100))),
      w: Math.round((5 + rand() * 3) * size),
      h: Math.round((8 + rand() * 5) * size),
      color: COLORS[Math.floor(rand() * COLORS.length)]!,
    };
  });
}

/**
 * The moment, centred on the banner at (`x`, `y`) of a table `width` × `height`, its light `w` wide. `pace` presses
 * its times (victoryPace).
 */
export const VictoryBurst = memo(function VictoryBurst({ x, y, w, width, height, pace }: { x: number; y: number; w: number; width: number; height: number; pace: number }) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => setOver(true), VICTORY_MS * pace);
    return () => clearTimeout(h);
  }, [pace]);
  // Fewer on a phone: the same moment, less of the table under it.
  const pieces = useMemo(() => confettiPieces(width < 640 ? 18 : 36, width, height), [width, height]);
  if (over) return null;
  const ms = (n: number) => `${Math.round(n * pace)}ms`;
  const glow = Math.min(w, 420);
  return (
    <>
      {/* The light lies on the felt, under the board, the banner and the seats: it never washes over what they say. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] overflow-hidden">
        <div className="jc-victory-light" style={{ left: x, top: y, width: glow * 1.6, height: Math.max(96, glow * 0.5), animationDuration: ms(1500) }} data-testid="victory-light" />
      </div>
      <div aria-hidden className="pointer-events-none absolute inset-0 z-30 overflow-hidden" data-testid="victory-burst">
      {pieces.map((p, i) => (
        <span
          key={i}
          className="jc-confetti"
          style={{ left: x, top: y, '--dx': `${p.dx}px`, animationDelay: ms(p.delay), animationDuration: ms(p.dur) } as CSSProperties}
        >
          <i style={{ width: p.w, height: p.h, background: p.color, '--up': `${p.up}px`, '--down': `${p.down}px`, '--rot': `${p.rot}deg`, animationDelay: ms(p.delay), animationDuration: ms(p.dur) } as CSSProperties} />
        </span>
      ))}
      </div>
    </>
  );
});
