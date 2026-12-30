import type { NoteColor } from '@jc/types';
import { CircleIcon, DiamondIcon, HexagonIcon, SquareIcon, StarIcon, TriangleIcon, type LucideIcon } from '@jc/ui';

/** Every note colour has a shape of its own, so none is told by colour alone. */
export const NOTE_SHAPES: Record<NoteColor, LucideIcon> = {
  red: CircleIcon,
  orange: TriangleIcon,
  yellow: StarIcon,
  green: SquareIcon,
  blue: DiamondIcon,
  purple: HexagonIcon,
};
