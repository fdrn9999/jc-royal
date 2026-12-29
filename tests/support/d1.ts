import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { root } from './worker';

/** The state the shared test worker uses; tests that start their own worker pass theirs. */
const MAIN_STATE = resolve(root, 'tests/.state/main');

/**
 * Runs SQL against the local D1 the test worker uses (outside the application, like an operator console).
 * Asynchronous on purpose: a blocking spawnSync of a few seconds keeps the HTTP client from noticing that the dev
 * server closed its idle keep-alive connection, and the next request then fails with ECONNRESET.
 *
 * This runs in a second process on the SQLite file the worker has open, so while the worker writes (tables left by
 * earlier test files keep playing) it can get SQLITE_BUSY. A batch that fails that way leaves nothing behind, so it is
 * retried; any other error fails at once. The lock shows up in other words too ("Failed to get session commit token:
 * internal error", "internal error", and a runtime that dies under it answers "fetch failed"); a single SELECT changes
 * nothing, so it is retried on those as well.
 */
export async function d1<T = Record<string, unknown>>(sql: string, state = MAIN_STATE): Promise<T[]> {
  const wrangler = resolve(root, 'node_modules/wrangler/bin/wrangler.js');
  const args = [wrangler, 'd1', 'execute', 'jc-royal-db', '--local', '--persist-to', state, '-c', 'apps/api/wrangler.jsonc', '--json', '--command', sql];
  const readOnly = /^\s*SELECT\b/i.test(sql) && !/;\s*\S/.test(sql);
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: root, encoding: 'utf8' });
      const out = JSON.parse(stdout.slice(stdout.indexOf('['))) as { results: T[] }[];
      return out.flatMap((x) => x.results);
    } catch (e) {
      // With --json wrangler reports a failed statement on stdout, which the bare error message leaves out.
      const { stdout, stderr, message, code, signal } = e as Error & { stdout?: string; stderr?: string; code?: number | string; signal?: string };
      const why = [`exit ${code ?? signal}`, stdout, stderr, stdout || stderr ? '' : message].map((s) => s?.trim()).filter(Boolean).join('\n').slice(0, 2000);
      const busy = why.includes('SQLITE_BUSY') || (readOnly && /fetch failed|internal error/.test(why));
      if (!busy || attempt >= 10) throw new Error(`d1 execute failed (attempt ${attempt}): ${why}`);
      await new Promise((r) => setTimeout(r, 100 * attempt + Math.random() * 100));
    }
  }
}

/** The one database file of a worker's local D1. */
function d1File(state: string): string {
  const dir = resolve(state, 'v3/d1/miniflare-D1DatabaseObject');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  if (files.length !== 1) throw new Error(`expected one local D1 file, found ${files.join(', ') || 'none'}`);
  return resolve(dir, files[0]!);
}

/**
 * Holds the local D1's write lock from this process until the returned function is called, so the worker's D1 calls
 * fail meanwhile, reads included (local D1 takes a commit token for every query): a stand-in for D1 being unreachable.
 * Taking the lock waits for a write the worker has under way. Releasing it with SQL commits that SQL in the same
 * transaction: a write that landed although the worker's call failed (its reply was lost).
 */
export function holdD1WriteLock(state = MAIN_STATE): (commitSql?: string) => void {
  const db = new DatabaseSync(d1File(state), { timeout: 10_000 });
  db.exec('BEGIN IMMEDIATE');
  return (commitSql?: string) => {
    try {
      if (commitSql) {
        db.exec(commitSql);
        db.exec('COMMIT');
      } else db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  };
}

/**
 * The columns (`table.column`) in which any value holds one of these words, in either case: every table and column the
 * database has, so one added later is searched too. What is stored packed (the engine log of a hand: gzip as base64) is
 * read as well. Reads the file the worker has open, as holdD1WriteLock does.
 */
export function columnsWith(words: string[], state = MAIN_STATE): string[] {
  const wanted = words.map((w) => w.toLowerCase());
  const holds = (text: string): boolean => {
    const lower = text.toLowerCase();
    const packed = text.match(/\bH4sI[\w+/]+=*/g) ?? [];
    return wanted.some((w) => lower.includes(w)) || packed.some((p) => holds(gunzipSync(Buffer.from(p, 'base64')).toString('utf8')));
  };
  const db = new DatabaseSync(d1File(state), { readOnly: true, timeout: 10_000 });
  try {
    const found = new Set<string>();
    for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all()) {
      for (const row of db.prepare(`SELECT * FROM "${name}"`).iterate()) {
        for (const [column, value] of Object.entries(row)) {
          if (value instanceof Uint8Array ? holds(Buffer.from(value).toString('utf8')) : typeof value === 'string' && holds(value)) found.add(`${name}.${column}`);
        }
      }
    }
    return [...found].sort();
  } finally {
    db.close();
  }
}
