import { DrizzleQueryError } from 'drizzle-orm';
import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';

/** `insert users` of a statement: what it does and to which table. */
function statementName(query: string): string {
  const verb = /^\s*(\w+)/.exec(query)?.[1]?.toLowerCase() ?? 'query';
  const table = /\b(?:into|from|update)\s+["`]?(\w+)/i.exec(query)?.[1];
  return table ? `${verb} ${table}` : verb;
}

/**
 * An error for the log, on one line: its class and message, and for a failed query D1's own reason and which statement
 * it was. Never the values a statement was given (drizzle's message lists them, and D1 quotes one it cannot store).
 */
export function errorText(e: unknown): string {
  const text = e instanceof DrizzleQueryError ? `${String(e.cause ?? 'query failed')} (${statementName(e.query)})` : String(e);
  return text.replace(/ for value '[\s\S]*'/, '').replace(/\s*\n\s*/g, ' ');
}

/** The request for the log: its method and declared route (`/api/auth/referral/:code`), never the path that was asked. */
export function routeText(c: Context): string {
  // Middleware is registered for every method ('ALL'); the first route with a method is the one that answers.
  return `${c.req.method} ${matchedRoutes(c).find((r) => r.method !== 'ALL')?.path ?? '(no route)'}`;
}
