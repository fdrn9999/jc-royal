// E2E server: fresh local D1/DO state + real workerd (api + game workers) serving the built web app.
// Requires `pnpm --filter @jc/web build` (done by the Playwright config's webServer command).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startPictureHost } from '../support/picture-host.mjs';

const root = process.cwd();
const state = resolve(root, 'tests/.state/e2e');
const wrangler = resolve(root, 'node_modules/wrangler/bin/wrangler.js');
rmSync(state, { recursive: true, force: true });
for (const app of ['apps/api', 'apps/game-worker']) {
  const target = resolve(root, app, '.dev.vars');
  if (!existsSync(target)) copyFileSync(resolve(root, app, '.dev.vars.example'), target);
}
const run = (args) => {
  const r = spawnSync(process.execPath, [wrangler, ...args], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
};
run(['d1', 'migrations', 'apply', 'jc-royal-db', '--local', '--persist-to', state, '-c', 'apps/api/wrangler.jsonc']);
const seed = resolve(root, 'tests/.state/e2e-seed.sql');
writeFileSync(
  seed,
  `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds) VALUES
   ('e2e-hu', 'E2E Heads-up', 2, 5, 10, 100, 1000, 30), ('e2e-six', 'E2E Six', 6, 5, 10, 100, 1000, 30), ('e2e-touch', 'E2E Touch', 2, 5, 10, 100, 1000, 30), ('e2e-academy', 'E2E Academy', 2, 5, 10, 100, 1000, 30), ('e2e-coach', 'E2E Coach', 2, 5, 10, 100, 1000, 30), ('e2e-social', 'E2E Social', 6, 5, 10, 100, 1000, 30);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, beginner) VALUES ('e2e-rookie', 'E2E Rookie', 6, 1, 2, 20, 200, 30, 1);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds) VALUES ('e2e-together', 'E2E Together', 2, 5, 10, 100, 1000, 30), ('e2e-reconnect', 'E2E Reconnect', 2, 5, 10, 100, 1000, 30), ('e2e-recover', 'E2E Recover', 2, 5, 10, 100, 1000, 60),
   ('e2e-keys', 'E2E Keys', 2, 5, 10, 100, 1000, 30), ('e2e-keys-touch', 'E2E Keys Touch', 2, 5, 10, 100, 1000, 30), ('e2e-dock', 'E2E Dock', 2, 5, 10, 100, 1000, 60), ('e2e-dialog', 'E2E Dialog', 2, 5, 10, 100, 1000, 60), ('e2e-chat', 'E2E Chat', 2, 5, 10, 100, 1000, 60),
   ('e2e-quick-a', 'E2E Quick A', 2, 7, 14, 140, 1400, 30), ('e2e-quick-b', 'E2E Quick B', 2, 7, 14, 140, 1400, 30), ('e2e-quick-m', 'E2E Quick Mobile', 2, 9, 18, 180, 1800, 30),
   ('e2e-topup', 'E2E Top-up', 2, 5, 10, 100, 1000, 30), ('e2e-topup-m', 'E2E Top-up Mobile', 2, 5, 10, 100, 1000, 30), ('e2e-topup-open', 'E2E Top-up Open', 2, 5, 10, 100, 1000, 30), ('e2e-topup-drain', 'E2E Top-up Drain', 2, 50, 100, 9000, 9900, 30),
   ('e2e-rebuy', 'E2E Rebuy', 2, 5, 10, 100, 1000, 30), ('e2e-autotop', 'E2E Auto top-up', 2, 5, 10, 100, 1000, 30), ('e2e-autotop-m', 'E2E Auto top-up Mobile', 2, 5, 10, 100, 1000, 30), ('e2e-stats', 'E2E Stats', 2, 5, 10, 100, 1000, 30), ('e2e-stats-m', 'E2E Stats Mobile', 2, 5, 10, 100, 1000, 30), ('e2e-sess', 'E2E Sessions', 2, 5, 10, 100, 1000, 30),
   ('e2e-resend', 'E2E Resend', 2, 5, 10, 100, 1000, 30), ('e2e-refuse', 'E2E Refuse', 2, 5, 10, 100, 1000, 60), ('e2e-turn', 'E2E Turn', 2, 5, 10, 100, 1000, 60), ('e2e-pre', 'E2E Pre-action', 2, 5, 10, 100, 1000, 30), ('e2e-muck', 'E2E Muck', 2, 5, 10, 100, 1000, 30), ('e2e-show', 'E2E Show', 2, 5, 10, 100, 1000, 30), ('e2e-reveal', 'E2E Reveal', 2, 5, 10, 100, 1000, 30), ('e2e-replay', 'E2E Replay', 2, 5, 10, 100, 1000, 30), ('e2e-uncalled', 'E2E Uncalled', 2, 5, 10, 100, 1000, 30),
   ('e2e-kick', 'E2E Emergency', 2, 5, 10, 100, 1000, 30), ('e2e-maint', 'E2E Maintenance', 2, 5, 10, 100, 1000, 30), ('e2e-close', 'E2E Close', 2, 5, 10, 100, 1000, 30),
   ('e2e-role', 'E2E Role', 6, 5, 10, 100, 1000, 60), ('e2e-bb', 'E2E Big Blinds', 2, 10, 20, 200, 2000, 60), ('e2e-card', 'E2E Card', 2, 5, 10, 100, 1000, 30), ('e2e-hud', 'E2E HUD', 2, 5, 10, 100, 1000, 30), ('e2e-notes', 'E2E Notes', 6, 5, 10, 100, 1000, 30), ('e2e-notes-m', 'E2E Notes Mobile', 6, 5, 10, 100, 1000, 30), ('e2e-rabbit', 'E2E Rabbit', 2, 5, 10, 100, 1000, 30), ('e2e-rabbit-late', 'E2E Rabbit late', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-lost', 'E2E Rabbit lost', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-old', 'E2E Rabbit old', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-dup', 'E2E Rabbit dup', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-drop', 'E2E Rabbit drop', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-swept', 'E2E Rabbit swept', 2, 5, 10, 100, 1000, 60), ('e2e-rabbit-sizes', 'E2E Rabbit sizes', 2, 5, 10, 100, 1000, 60), ('e2e-selfhud', 'E2E Self HUD', 2, 5, 10, 100, 1000, 30),
  ('e2e-react', 'E2E Reactions', 6, 5, 10, 100, 1000, 60), ('e2e-refill', 'E2E Refill', 2, 5, 10, 100, 1000, 60), ('e2e-tb', 'E2E Time bank', 2, 5, 10, 100, 1000, 60), ('e2e-fold', 'E2E Fold leave', 6, 5, 10, 100, 1000, 60), ('e2e-fold2', 'E2E Fold cancel', 2, 5, 10, 100, 1000, 60), ('e2e-fold-m', 'E2E Fold leave Mobile', 2, 5, 10, 100, 1000, 60),
   ('e2e-req', 'E2E Required', 6, 5, 10, 100, 1000, 120), ('e2e-req-wide', 'E2E Required Wide', 6, 5, 10, 100, 1000, 120), ('e2e-req-text', 'E2E Required Text', 6, 5, 10, 100, 1000, 120), ('e2e-req-nine', 'E2E Required Nine', 9, 5, 10, 100, 1000, 120), ('e2e-link', 'E2E Link', 2, 5, 10, 100, 1000, 120);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, allow_spectators) VALUES
   ('e2e-lobby-full', 'E2E Lobby Hidden', 2, 3, 6, 60, 600, 30, 0), ('e2e-lobby-fav', 'E2E Lobby Fav', 6, 3, 6, 60, 600, 30, 1), ('e2e-lobby-m', 'E2E Lobby Mobile', 2, 3, 6, 60, 600, 30, 0),
   ('e2e-lobby-long', 'E2E 이름이 아주 긴 테이블은 휴대폰 로비에서 말줄임표로 끝납니다', 2, 3, 6, 60, 600, 30, 1),
   ('e2e-mine', 'E2E Mine', 2, 5, 10, 100, 1000, 60, 0), ('e2e-mine-wait', 'E2E Mine Waitlist', 2, 5, 10, 100, 1000, 60, 1), ('e2e-mine-m', 'E2E Mine Mobile', 2, 5, 10, 100, 1000, 60, 0),
   ('e2e-mine-switch', 'E2E Mine Switch', 2, 5, 10, 100, 1000, 60, 1);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, is_private, join_code_hash, allow_spectators) VALUES
   ('e2e-secret', 'E2E Secret', 6, 5, 10, 100, 1000, 30, 1, '${createHash('sha256').update('e2e-secret:secret-77').digest('base64url')}', 1),
   ('e2e-vault', 'E2E Vault', 6, 5, 10, 100, 1000, 30, 1, '${createHash('sha256').update('e2e-vault:vault-88').digest('base64url')}', 0),
   ('e2e-mine-vault', 'E2E Mine Vault', 2, 5, 10, 100, 1000, 60, 1, '${createHash('sha256').update('e2e-mine-vault:mine-99').digest('base64url')}', 0);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, bots_enabled, bot_level, bot_max, bot_fill_to) VALUES
   ('e2e-bots-m', 'E2E Bots Mobile', 6, 5, 10, 100, 1000, 60, 1, 'normal', 2, 3), ('e2e-hud-bots', 'E2E HUD Bots', 6, 5, 10, 100, 1000, 60, 1, 'normal', 2, 3), ('e2e-sweep', 'E2E Sweep', 6, 5, 10, 100, 1000, 60, 1, 'normal', 2, 3), ('e2e-bots-admin', 'E2E Bots Admin', 2, 5, 10, 100, 1000, 60, 1, 'hard', 1, 2),
   ('e2e-nine', 'E2E Nine', 9, 5, 10, 100, 1000, 60, 1, 'normal', 8, 9), ('e2e-sound', 'E2E Sound', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2), ('e2e-sound-bot', 'E2E Sound Bot', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2),
   ('e2e-music', 'E2E Music', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2), ('e2e-music-b', 'E2E Music B', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2),
   ('e2e-phones', 'E2E Phones', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-flip', 'E2E Flip', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2),
   ('e2e-ov2', 'E2E Overlap 2', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2), ('e2e-ov6', 'E2E Overlap 6', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-ov9', 'E2E Overlap 9', 9, 5, 10, 100, 1000, 60, 1, 'normal', 8, 9),
   ('e2e-bd2', 'E2E Board 2', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2), ('e2e-bd6', 'E2E Board 6', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-bd9', 'E2E Board 9', 9, 5, 10, 100, 1000, 60, 1, 'normal', 8, 9),
   ('e2e-clock', 'E2E Clock', 6, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2),
   ('e2e-tx6', 'E2E Text 6', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-tx9', 'E2E Text 9', 9, 5, 10, 100, 1000, 60, 1, 'normal', 8, 9),
   ('e2e-stable', 'E2E Stable', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-stable-c', 'E2E Stable Coach', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6),
   ('e2e-rc2', 'E2E Recovery 2', 2, 5, 10, 100, 1000, 60, 1, 'normal', 1, 2), ('e2e-rc6', 'E2E Recovery 6', 6, 5, 10, 100, 1000, 60, 1, 'normal', 5, 6), ('e2e-rc9', 'E2E Recovery 9', 9, 5, 10, 100, 1000, 60, 1, 'normal', 8, 9),
   ('e2e-deep', 'E2E Deep', 2, 1, 3, 30, 10000, 60, 1, 'normal', 1, 2),
   ('e2e-boticon', 'E2E Bot Icon', 9, 5, 10, 100, 1000, 60, 1, 'normal', 7, 9), ('e2e-boticon6', 'E2E Bot Icon 6', 6, 5, 10, 100, 1000, 60, 1, 'expert', 5, 6);
   INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds, bots_enabled, bot_level, bot_max, bot_fill_to, beginner) VALUES
   ('e2e-dock-bots', 'E2E Dock Bots', 6, 1, 2, 20, 200, 60, 1, 'normal', 3, 4, 0);
   INSERT INTO bot_policies (version, enabled, fund_limit, max_bots, change, reason) VALUES (2, 1, 1000000, 20, 'policy', 'e2e seed');
   INSERT INTO referral_policies (version, enabled, paused, referrer_amount, invitee_amount, daily_cap, total_cap, min_hands, burst_limit, change, reason) VALUES (2, 1, 0, 1000, 1000, 5, 50, 0, 20, 'policy', 'e2e seed');`,
);
run(['d1', 'execute', 'jc-royal-db', '--local', '--persist-to', state, '-c', 'apps/api/wrangler.jsonc', '--file', seed]);
const pictures = await startPictureHost();
const child = spawn(
  process.execPath,
  [wrangler, 'dev', '-c', 'apps/api/wrangler.jsonc', '-c', 'apps/game-worker/wrangler.jsonc', '--persist-to', state, '--port', '8798', '--inspector-port', '9798',
    '--var', 'PBKDF2_ITERATIONS:1000', '--var', 'RATE_LIMIT_IP_SCALE:1000', '--var', 'ADMIN_BOOTSTRAP_TOKEN:e2e-bootstrap-token-0123456789',
    '--var', `AVATAR_SINK_URL:${pictures.url}`],
  { cwd: root, stdio: 'inherit' },
);
const stop = () => child.kill();
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => process.exit(code ?? 0));
