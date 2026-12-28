/**
 * Searches by a text: whether a column has it anywhere in it, as it was typed and without regard to the case of A to Z.
 * Not LIKE: D1 refuses a pattern over 50 bytes, which is 16 Korean characters between two `%`, and in a pattern `%` and
 * `_` stand for other characters. Neither way can use an index.
 */
import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/** For a statement written as text: `param` is the placeholder the searched text is bound to. */
export const containsSql = (column: string, param = '?') => `instr(lower(${column}), lower(${param})) > 0`;

/** The same condition for a Drizzle query. */
export const contains = (column: AnyColumn, text: string): SQL => sql`instr(lower(${column}), lower(${text})) > 0`;
