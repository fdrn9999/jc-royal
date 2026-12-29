// Bundle guard: the offline poker engine must stay in the lazy Academy chunk, never in the
// entry bundle every visitor downloads. Run after `pnpm --filter @jc/web build`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dist = 'apps/web/dist';
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entry = html.match(/src="\/assets\/(index-[^"]+\.js)"/)?.[1];
if (!entry) throw new Error('entry chunk not found in index.html');
// Chunks the page preloads next to the entry (code shared with lazy pages) are downloaded up front too.
const initial = [entry, ...[...html.matchAll(/rel="modulepreload"[^>]*href="\/assets\/([^"]+\.js)"/g)].map((m) => m[1])];
const files = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.js'));
// String literals that only exist in poker-engine-ts / the HandEngine adapter.
const ENGINE_MARKERS = ['double-last-bet', 'chip conservation violated'];
const has = (f, m) => readFileSync(join(dist, 'assets', f), 'utf8').includes(m);
const problems = [];
for (const f of initial) for (const m of ENGINE_MARKERS) if (has(f, m)) problems.push(`initial chunk ${f} contains engine code ("${m}")`);
const engineChunks = files.filter((f) => !initial.includes(f) && ENGINE_MARKERS.every((m) => has(f, m)));
if (engineChunks.length === 0) problems.push('no lazy chunk contains the engine (academy chunk missing?)');
const kb = Math.round(initial.reduce((n, f) => n + statSync(join(dist, 'assets', f)).size, 0) / 1024);
// 656 since the in-game UX work: main stood at the old 650 exactly, and the table's new Korean lines (the result's
// reason, the showdown settings) ride in the entry's dictionary (+4 KB). 662 since the table's recorded effects: main
// stood at 654, and the engine that plays them (packages/audio table-sfx.ts: 18 recordings' URLs, their mixing policy,
// the voices) lives on the sound engine every page shares, as its synthesized table sounds already do (+6 KB). The
// recordings themselves are separate files, fetched only once a table opens. 666 since the footer's trust badges: main
// stood at 662 (661.5), and the badges (components/TrustBadges.tsx: three icons, their links and Korean labels) are in
// every page's footer (+3 KB); what they link to, /trust, loads on demand. 602, down from 666, since what no first screen
// needs left it (662 to 598 KB): the settings dialog with the table's panels and the sound engine, the arrival notices,
// the password reset, the referral link's box and what the Academy's lessons do to their progress load on demand.
const LIMIT_KB = 602;
if (kb > LIMIT_KB) problems.push(`entry bundle ${kb} KB exceeds ${LIMIT_KB} KB`);
console.log(`entry ${initial.join(' + ')}: ${kb} KB; engine in: ${engineChunks.join(', ') || '—'}`);
if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log('✓ bundle guard passed');
