import { sql, type AnyColumn, type SQL } from 'drizzle-orm';

/**
 * `column IN (ids)` for a list that may be long. `inArray` binds a value per id and D1 refuses a query with more than
 * 100 of them; here the whole list is one value. An empty list matches nothing.
 */
export const inIds = (column: AnyColumn, ids: readonly string[]): SQL => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
