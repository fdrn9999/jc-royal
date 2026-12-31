import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Members' pictures come from our own address (apps/api/src/routes/avatars.ts), and no page has others.
it.each(['web', 'admin'])('the %s app shows pictures of its own only', (app) => {
  const headers = readFileSync(new URL(`../../${app}/public/_headers`, import.meta.url), 'utf8');
  expect(/img-src ([^;]+);/.exec(headers)?.[1]).toBe("'self' data:");
});
