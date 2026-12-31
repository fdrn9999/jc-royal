import { schema } from '@jc/db';
import {
  ageOn,
  avatarPath,
  ChangePasswordSchema,
  DeleteAccountSchema,
  EmailVerificationConfirmSchema,
  EmailVerificationRequestSchema,
  isoDate,
  LoginSchema,
  MEMBER_HEADER,
  MIN_SIGNUP_AGE,
  PRIVACY_NOTICE_VERSION,
  RegisterSchema,
  ResetConfirmSchema,
  ResetRequestSchema,
  shownVip,
  UpdateProfileSchema,
  type EmailVerificationSentDto,
  type MeDto,
  type SignupOptionsDto,
} from '@jc/types';
import { and, eq, gt, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { adminMonitorTableChanged } from '../lib/admin-monitor';
import { requireUser } from '../lib/auth';
import { sendMessages } from '../lib/community';
import { dummyHash, hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto';
import { fail, parseBody } from '../lib/http';
import { errorText } from '../lib/log';
import { mailEnabled, passwordResetMail, sendMail, verificationCodeMail } from '../lib/mail';
import { inboxSignIn } from '../lib/inbox';
import { notices } from '../lib/notices';
import { saveSignupConsent } from '../lib/notification-settings';
import { setPassword } from '../lib/password';
import { clientIp, clientNetwork, rateLimit } from '../lib/rate-limit';
import { realtimeOutboxSend, realtimeToUsers } from '../lib/realtime';
import { checkReferralCode, findReferrer, recordReferral, settleReferral } from '../lib/referral';
import { refuseSignInInMaintenance } from '../lib/service';
import { createSession, destroySession, renewUserCookie } from '../lib/session';
import { signedOut } from '../lib/signout';
import { reloadRoom } from '../lib/tournament';
import { takeNickname } from '../lib/withdrawal';
import { lobbyTableChanged } from './tables';

/** `u`: the signed-in member, or their row read from D1 (which carries the stored VIP color instead). */
export function toMe(u: AuthUser & { vipColor?: string | null; isBot?: boolean }): MeDto {
  const vip = u.vip ?? shownVip(u);
  return {
    id: u.id,
    email: u.email,
    nickname: u.nickname,
    avatarUrl: u.avatarUrl,
    avatarSrc: avatarPath(u.id, u.avatarUrl),
    role: u.role,
    ...(vip ? { vip } : {}),
    balance: u.balance,
    locale: u.locale,
    createdAt: u.createdAt,
  };
}

async function loadMe(c: { var: AppEnv['Variables'] }, id: string): Promise<MeDto> {
  const u = await c.var.db.query.users.findFirst({ where: eq(schema.users.id, id) });
  if (!u) fail(404, 'not_found', 'user not found');
  return toMe(u);
}

/** D1 reports e.g. "UNIQUE constraint failed: users.email" (possibly wrapped by drizzle in `cause`). */
export function isUniqueViolation(e: unknown, column: string) {
  if (!(e instanceof Error)) return false;
  // Only inspect the constraint target: drizzle's message also embeds the full INSERT statement.
  const text = `${e.message} ${String((e as { cause?: unknown }).cause ?? '')}`;
  const target = /UNIQUE constraint failed: ([^:\n]+)/.exec(text)?.[1] ?? '';
  return target.includes(column);
}

/** Caps the password guesses of a signed-in device (a stolen session), over everything that asks for it again. */
function rateLimitReauth(c: Context<AppEnv>) {
  return rateLimit(c, `reauth:${c.var.user!.id}`, 10, 15 * 60 * 1000);
}

const HOUR = 60 * 60 * 1000;
const CODE_MINUTES = 10;
const PROOF_MINUTES = 30;
const RESEND_AFTER_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;

/**
 * Sign-up email verification is on whenever codes can be mailed, and always outside
 * production (the code is returned as `devCode` there). In production without a mail
 * provider it is off, because codes could not reach anyone.
 */
export const emailVerificationOn = (env: Env) => mailEnabled(env) || env.ENVIRONMENT !== 'production';

/** Uniform 6-digit code (rejection sampling avoids modulo bias). */
function sixDigitCode(): string {
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0]! >= 4_294_000_000);
  return String(buf[0]! % 1_000_000).padStart(6, '0');
}

const codeHash = (email: string, code: string) => sha256(`${email}:${code}`);

export const authRoutes = new Hono<AppEnv>()
  .get('/signup-options', (c) => c.json<SignupOptionsDto>({ emailVerification: emailVerificationOn(c.env), privacyNoticeVersion: PRIVACY_NOTICE_VERSION }))
  .post('/email-verification/request', async (c) => {
    const body = await parseBody(c, EmailVerificationRequestSchema);
    if (!emailVerificationOn(c.env)) fail(400, 'verification_off', 'email verification is not enabled');
    await rateLimit(c, `verify-ip:${clientNetwork(c)}`, 20, HOUR, { perIp: true });
    // Per-address cap so nobody can flood an inbox.
    await rateLimit(c, `verify-email:${body.email}`, 5, HOUR);
    const db = c.var.db;
    const ev = schema.emailVerifications;
    // Sign-up reports a taken address anyway; saying so here saves a pointless mail.
    const taken = await db.query.users.findFirst({ where: eq(schema.users.email, body.email), columns: { id: true } });
    if (taken) fail(409, 'email_taken', 'email already registered');
    const now = Date.now();
    const prev = await db.query.emailVerifications.findFirst({ where: eq(ev.email, body.email), columns: { createdAt: true, expiresAt: true, verifiedAt: true, attempts: true } });
    const wait = prev ? Math.ceil((prev.createdAt + RESEND_AFTER_SECONDS * 1000 - now) / 1000) : 0;
    if (wait > 0) {
      c.header('Retry-After', String(wait));
      // The code just sent still works: a page that lost its code step (an in-app browser reloading it) asks for that one.
      const codeExpiresInSeconds = prev && !prev.verifiedAt && prev.attempts < MAX_CODE_ATTEMPTS ? Math.max(0, Math.floor((prev.expiresAt - now) / 1000)) : 0;
      fail(429, 'resend_too_soon', 'wait before requesting another code', { retryAfterSeconds: wait, codeExpiresInSeconds });
    }
    const code = sixDigitCode();
    const row = { codeHash: await codeHash(body.email, code), attempts: 0, expiresAt: now + CODE_MINUTES * 60 * 1000, proofHash: null, verifiedAt: null, createdAt: now };
    await db.batch([
      // Sweep abandoned requests so unregistered addresses do not linger.
      db.delete(ev).where(lt(ev.expiresAt, now - 24 * HOUR)),
      db.insert(ev).values({ email: body.email, ...row }).onConflictDoUpdate({ target: ev.email, set: row }),
    ]);
    if (mailEnabled(c.env)) {
      try {
        await sendMail(c.env, { to: body.email, ...verificationCodeMail({ locale: body.locale, code, origin: c.env.APP_ORIGIN!, minutes: CODE_MINUTES }) });
      } catch (e) {
        console.error('verification mail failed', errorText(e));
        await db.delete(ev).where(eq(ev.email, body.email));
        fail(502, 'mail_failed', 'could not send the verification email');
      }
    }
    return c.json<EmailVerificationSentDto>({
      ok: true,
      expiresInMinutes: CODE_MINUTES,
      resendAfterSeconds: RESEND_AFTER_SECONDS,
      ...(c.env.ENVIRONMENT !== 'production' ? { devCode: code } : {}),
    });
  })
  .post('/email-verification/confirm', async (c) => {
    const body = await parseBody(c, EmailVerificationConfirmSchema);
    await rateLimit(c, `verify-confirm:${clientNetwork(c)}`, 60, HOUR, { perIp: true });
    const db = c.var.db;
    const ev = schema.emailVerifications;
    const now = Date.now();
    // Count the attempt before comparing, atomically, so parallel guesses cannot exceed the cap.
    const [hit] = await db
      .update(ev)
      .set({ attempts: sql`${ev.attempts} + 1` })
      .where(and(eq(ev.email, body.email), isNull(ev.verifiedAt), gt(ev.expiresAt, now), lt(ev.attempts, MAX_CODE_ATTEMPTS)))
      .returning({ attempts: ev.attempts, codeHash: ev.codeHash });
    if (!hit) {
      const row = await db.query.emailVerifications.findFirst({ where: eq(ev.email, body.email), columns: { expiresAt: true, verifiedAt: true } });
      if (row && !row.verifiedAt && row.expiresAt > now) fail(400, 'too_many_attempts', 'too many wrong codes; request a new one');
      fail(400, 'code_expired', 'code expired; request a new one');
    }
    if ((await codeHash(body.email, body.code)) !== hit.codeHash) {
      const left = MAX_CODE_ATTEMPTS - hit.attempts;
      if (left <= 0) fail(400, 'too_many_attempts', 'too many wrong codes; request a new one');
      fail(400, 'invalid_code', 'code does not match', { attemptsLeft: left });
    }
    const token = randomToken();
    await db.update(ev).set({ proofHash: await sha256(token), verifiedAt: now, expiresAt: now + PROOF_MINUTES * 60 * 1000 }).where(eq(ev.email, body.email));
    return c.json({ verificationToken: token, expiresInMinutes: PROOF_MINUTES });
  })
  .post('/register', async (c) => {
    await rateLimit(c, `register:${clientNetwork(c)}`, 10, HOUR, { perIp: true });
    const body = await parseBody(c, RegisterSchema);
    await refuseSignInInMaintenance(c);
    if (ageOn(body.birthDate, isoDate()) < MIN_SIGNUP_AGE) fail(400, 'underage', `members must be ${MIN_SIGNUP_AGE} or older`);
    const db = c.var.db;
    const ev = schema.emailVerifications;
    let emailVerifiedAt: number | null = null;
    if (body.emailVerificationToken) {
      const proof = await db.query.emailVerifications.findFirst({
        where: and(eq(ev.email, body.email), eq(ev.proofHash, await sha256(body.emailVerificationToken)), gt(ev.expiresAt, Date.now())),
        columns: { verifiedAt: true },
      });
      emailVerifiedAt = proof?.verifiedAt ?? null;
    }
    if (!emailVerifiedAt && emailVerificationOn(c.env)) fail(400, 'email_not_verified', 'verify the email address first');
    const nickTaken = await db.query.users.findFirst({ where: sql`lower(${schema.users.nickname}) = lower(${body.nickname})`, columns: { id: true } });
    if (nickTaken) fail(409, 'nickname_taken', 'nickname already in use');
    // A code that is given must be a member's (active, not a table bot): the form says so before anything is written.
    const referralCode = body.referralCode?.trim() ?? '';
    const referrer = referralCode ? await findReferrer(c.env.DB, referralCode) : null;
    if (referralCode && !referrer) fail(400, 'referral_invalid', 'the referral code is not valid');
    const id = crypto.randomUUID();
    const passwordHash = await hashPassword(body.password, Number(c.env.PBKDF2_ITERATIONS));
    const grant = Math.max(0, Number(c.env.SIGNUP_GRANT) || 0);
    const account = db.insert(schema.users).values({
      id,
      email: body.email,
      nickname: body.nickname,
      passwordHash,
      locale: body.locale,
      birthDate: body.birthDate,
      emailVerifiedAt,
      privacyConsentVersion: PRIVACY_NOTICE_VERSION,
      privacyConsentAt: Date.now(),
      balance: grant,
    });
    const welcomeChips = db.insert(schema.chipLedger).values({
      id: crypto.randomUUID(),
      userId: id,
      type: 'signup_grant',
      amount: grant,
      balanceAfter: grant,
      idempotencyKey: `signup:${id}`,
      memo: 'welcome chips',
    });
    // The proof is single-use. It survives a failed signup (e.g. a nickname race) so the member can retry.
    const usedProof = db.delete(ev).where(eq(ev.email, body.email));
    try {
      // The account and its welcome chips are one transaction: a signup that fails leaves nothing, and can be sent again.
      await db.batch(grant > 0 ? [account, welcomeChips, usedProof] : [account, usedProof]);
    } catch (e) {
      if (isUniqueViolation(e, 'nickname')) fail(409, 'nickname_taken', 'nickname already in use');
      // Same response as a fresh signup would leak nothing, but the user needs to know; keep it generic.
      if (isUniqueViolation(e, 'email')) fail(409, 'email_taken', 'email already registered');
      throw e;
    }
    // The optional push consents. A failure leaves them off (no push is sent; My page can give them again), never the
    // signup.
    try {
      await saveSignupConsent(c.env, id, body.pushConsent, Date.now());
    } catch (e) {
      console.error('signup push consent', errorText(e));
    }
    try {
      const welcome = await sendMessages(c.env.DB, { userIds: [id], category: 'system', ...notices(body.locale).welcome(grant) });
      if (welcome.event) realtimeOutboxSend(c, [welcome.event]);
    } catch (e) {
      console.error('welcome message', errorText(e));
    }
    // The referral is recorded under the policy in force now and paid if it may be; a failure here never fails the
    // signup (the referral, if recorded, is paid later by the member's card, the daily cron or an operator).
    if (referrer) {
      try {
        const rid = await recordReferral(c.env, {
          referrer,
          inviteeId: id,
          email: body.email,
          emailVerified: !!emailVerifiedAt,
          verificationRequired: emailVerificationOn(c.env),
          ip: clientIp(c),
        });
        await settleReferral(c.env, rid);
      } catch (e) {
        console.error('referral at signup', errorText(e));
      }
    }
    const sid = await createSession(c, { id, passwordHash }, 'user');
    // The device signed up on is known from the start: signing in on it later is not news.
    if (sid) await inboxSignIn(c, id, sid, { known: true });
    return c.json(await loadMe(c, id), 201);
  })
  /** The signup form's check of a referral code (lib/referral.ts): whose it is and what it gives now. */
  .get('/referral/:code', async (c) => {
    await rateLimit(c, `referral-code:${clientNetwork(c)}`, 30, 60_000, { perIp: true });
    return c.json(await checkReferralCode(c.env.DB, c.req.param('code').slice(0, 40)));
  })
  .post('/login', async (c) => {
    const body = await parseBody(c, LoginSchema);
    await rateLimit(c, `login-ip:${clientNetwork(c)}`, 30, 15 * 60 * 1000, { perIp: true });
    // Per address and network, so the wrong passwords of a stranger who knows an address do not keep its owner out.
    // By /48, because one IPv6 line has many /64 networks: ten of them, counted one by one, would reach the next limit.
    await rateLimit(c, `login-acct-net:${body.email}:${clientNetwork(c, 48)}`, 10, 15 * 60 * 1000);
    // Per address from everywhere, so guessing from many networks ends as well. A try refused above is not counted here: keeping the owner out takes ten networks.
    await rateLimit(c, `login-acct:${body.email}`, 100, 15 * 60 * 1000);
    const u = await c.var.db.query.users.findFirst({ where: eq(schema.users.email, body.email) });
    // A table bot's account has no password: it is refused like an unknown address.
    const ok = await verifyPassword(body.password, u && !u.isBot ? u.passwordHash : dummyHash(Number(c.env.PBKDF2_ITERATIONS)));
    if (!u || u.isBot || !ok || u.status === 'deleted') fail(401, 'invalid_credentials', 'email or password is incorrect');
    if (u.status === 'suspended') fail(403, 'suspended', u.suspendedReason ?? 'account suspended');
    // After the password check, so the refusal tells nothing to someone who does not know it.
    await refuseSignInInMaintenance(c, u.role);
    const sid = await createSession(c, u, 'user', body.remember);
    if (!sid) fail(401, 'invalid_credentials', 'email or password is incorrect');
    await inboxSignIn(c, u.id, sid);
    return c.json(toMe(u));
  })
  .post('/logout', async (c) => {
    const gone = await destroySession(c, 'user');
    if (gone) signedOut(c, { user: gone.userId, session: gone.id });
    return c.json({ ok: true });
  })
  .post('/password-reset/request', async (c) => {
    const body = await parseBody(c, ResetRequestSchema);
    await rateLimit(c, `reset:${clientNetwork(c)}`, 5, 60 * 60 * 1000, { perIp: true });
    // Per-address cap, applied whether or not the account exists, so nobody can flood an inbox.
    await rateLimit(c, `reset-email:${body.email}`, 3, 60 * 60 * 1000);
    const u = await c.var.db.query.users.findFirst({ where: and(eq(schema.users.email, body.email), eq(schema.users.status, 'active'), eq(schema.users.isBot, false)) });
    let devToken: string | undefined;
    if (u) {
      const token = randomToken();
      await c.var.db.insert(schema.passwordResets).values({ tokenHash: await sha256(token), userId: u.id, expiresAt: Date.now() + 30 * 60 * 1000 });
      if (mailEnabled(c.env)) {
        const origin = c.env.APP_ORIGIN!;
        const mail = passwordResetMail({ locale: u.locale, nickname: u.nickname, link: `${origin}/reset?token=${encodeURIComponent(token)}`, origin, minutes: 30 });
        // Sent after the response so its latency does not reveal whether the account exists.
        c.executionCtx.waitUntil(sendMail(c.env, { to: u.email, ...mail }).catch((e) => console.error('password reset mail failed', errorText(e))));
      }
      // Without a mail provider an admin issues the link from the admin console
      // (docs/ADMIN_SECURITY.md). Outside production the token is also returned
      // so the flow can be exercised.
      if (c.env.ENVIRONMENT !== 'production') devToken = token;
    }
    return c.json({ ok: true, ...(devToken ? { devToken } : {}) });
  })
  .post('/password-reset/confirm', async (c) => {
    const body = await parseBody(c, ResetConfirmSchema);
    await rateLimit(c, `reset-confirm:${clientNetwork(c)}`, 10, 60 * 60 * 1000, { perIp: true });
    const hash = await sha256(body.token);
    const db = c.var.db;
    const row = await db.query.passwordResets.findFirst({
      where: and(eq(schema.passwordResets.tokenHash, hash), isNull(schema.passwordResets.usedAt), gt(schema.passwordResets.expiresAt, Date.now())),
    });
    if (!row) fail(400, 'invalid_token', 'reset link is invalid or expired');
    const newHash = await hashPassword(body.newPassword, Number(c.env.PBKDF2_ITERATIONS));
    // The link may have been used, ended or run out while the password was being prepared.
    if (!(await setPassword(c.env.DB, { userId: row.userId, newHash, now: Date.now(), with: { resetHash: hash } }))) fail(400, 'invalid_token', 'reset link is invalid or expired');
    signedOut(c, { user: row.userId });
    return c.json({ ok: true });
  })
  // ----- authenticated -----
  .get('/me', requireUser, async (c) => {
    renewUserCookie(c);
    return c.json(toMe(c.var.user!));
  })
  .patch('/me', requireUser, async (c) => {
    const me = c.var.user!;
    // A change named for the member whose page made it is not another's, who signed in in this browser since.
    if ((c.req.header(MEMBER_HEADER) ?? me.id) !== me.id) fail(409, 'account_changed', 'another member is signed in now');
    const body = await parseBody(c, UpdateProfileSchema);
    const db = c.var.db;
    if (body.nickname && body.nickname.toLowerCase() !== me.nickname.toLowerCase()) {
      const taken = await db.query.users.findFirst({
        where: and(sql`lower(${schema.users.nickname}) = lower(${body.nickname})`, ne(schema.users.id, me.id)),
        columns: { id: true },
      });
      if (taken) fail(409, 'nickname_taken', 'nickname already in use');
    }
    let saved: D1Result;
    try {
      saved = await db
        .update(schema.users)
        .set({
          ...(body.nickname !== undefined ? { nickname: body.nickname } : {}),
          ...(body.avatarUrl !== undefined ? { avatarUrl: body.avatarUrl } : {}),
          ...(body.locale !== undefined ? { locale: body.locale } : {}),
          updatedAt: Date.now(),
        })
        // (An account withdrawn since the request was let in stays as the withdrawal left it.)
        .where(and(eq(schema.users.id, me.id), eq(schema.users.status, 'active')));
    } catch (e) {
      if (isUniqueViolation(e, 'nickname')) fail(409, 'nickname_taken', 'nickname already in use');
      throw e;
    }
    if (!saved.meta.changes) fail(401, 'unauthorized', 'login required');
    // The member's other pages and devices read the account again (the header's nickname and avatar, the language).
    realtimeToUsers(c, [me.id], { scope: 'user', type: 'account.changed' });
    return c.json(await loadMe(c, me.id));
  })
  .get('/nickname-available', async (c) => {
    const nick = c.req.query('nickname') ?? '';
    await rateLimit(c, `nick:${clientNetwork(c)}`, 60, 60 * 1000, { perIp: true });
    const u = await c.var.db.query.users.findFirst({ where: sql`lower(${schema.users.nickname}) = lower(${nick})`, columns: { id: true } });
    return c.json({ available: !u });
  })
  .post('/me/password', requireUser, async (c) => {
    const body = await parseBody(c, ChangePasswordSchema);
    const me = c.var.user!;
    await rateLimitReauth(c);
    const u = await c.var.db.query.users.findFirst({ where: eq(schema.users.id, me.id) });
    if (!u || !(await verifyPassword(body.currentPassword, u.passwordHash))) fail(400, 'invalid_credentials', 'current password is incorrect');
    const newHash = await hashPassword(body.newPassword, Number(c.env.PBKDF2_ITERATIONS));
    const keep = c.var.session!.id;
    // Another device, or a reset link, may have set a new one meanwhile: the one given here is the current one no more.
    if (!(await setPassword(c.env.DB, { userId: me.id, newHash, now: Date.now(), with: { currentHash: u.passwordHash }, keep }))) {
      fail(400, 'invalid_credentials', 'current password is incorrect');
    }
    signedOut(c, { user: me.id, except: keep });
    realtimeToUsers(c, [me.id], { scope: 'user', type: 'notification.changed' });
    return c.json({ ok: true });
  })
  .get('/me/sessions', requireUser, async (c) => {
    const rows = await c.var.db.query.sessions.findMany({
      where: and(eq(schema.sessions.userId, c.var.user!.id), eq(schema.sessions.kind, 'user'), gt(schema.sessions.expiresAt, Date.now())),
      columns: { id: true, createdAt: true, lastSeenAt: true, userAgent: true, ip: true },
    });
    return c.json(rows.map((r) => ({ ...r, current: r.id === c.var.session!.id })));
  })
  .delete('/me/sessions/:id', requireUser, async (c) => {
    const gone = await c.var.db
      .delete(schema.sessions)
      .where(and(eq(schema.sessions.id, c.req.param('id')), eq(schema.sessions.userId, c.var.user!.id)))
      .returning({ id: schema.sessions.id });
    if (gone[0]) signedOut(c, { user: c.var.user!.id, session: gone[0].id });
    return c.json({ ok: true });
  })
  .post('/me/delete', requireUser, async (c) => {
    const body = await parseBody(c, DeleteAccountSchema);
    const me = c.var.user!;
    const db = c.var.db;
    await rateLimitReauth(c);
    const u = await db.query.users.findFirst({ where: eq(schema.users.id, me.id) });
    if (!u || !(await verifyPassword(body.password, u.passwordHash))) fail(400, 'invalid_credentials', 'password is incorrect');
    const seated = await db.query.tableSessions.findFirst({ where: and(eq(schema.tableSessions.userId, me.id), eq(schema.tableSessions.status, 'seated')) });
    if (seated) fail(409, 'seated', 'leave all tables before deleting the account');
    const tomb = `deleted-${me.id}`;
    // The account goes only while the password it was asked with still counts: a reset or a change meanwhile keeps it, and
    // everything the statements after the first would take.
    const ifGone = (where: SQL | undefined) => and(where, sql`EXISTS (SELECT 1 FROM users WHERE id = ${me.id} AND status = 'deleted')`);
    const rest = [
      db.delete(schema.sessions).where(ifGone(eq(schema.sessions.userId, me.id))),
      // Friends, pending requests and blocks (made by or against the account) go with it.
      db.delete(schema.friendships).where(ifGone(or(eq(schema.friendships.userA, me.id), eq(schema.friendships.userB, me.id)))),
      db.delete(schema.userBlocks).where(ifGone(or(eq(schema.userBlocks.blockerId, me.id), eq(schema.userBlocks.blockedId, me.id)))),
      // 1:1 conversations both ways: the other member can no longer open them, so nothing is kept for anyone. A report
      // already filed keeps its own copy of the reported messages (reports.context) for review.
      db.delete(schema.directMessages).where(ifGone(or(eq(schema.directMessages.senderId, me.id), eq(schema.directMessages.recipientId, me.id)))),
      db.delete(schema.messages).where(ifGone(eq(schema.messages.userId, me.id))),
      db.delete(schema.academyProgress).where(ifGone(eq(schema.academyProgress.userId, me.id))),
      db.delete(schema.academyGtoProgress).where(ifGone(eq(schema.academyGtoProgress.userId, me.id))),
      db.delete(schema.userBadges).where(ifGone(eq(schema.userBadges.userId, me.id))),
      db.delete(schema.challengeCompletions).where(ifGone(eq(schema.challengeCompletions.userId, me.id))),
      db.delete(schema.passwordResets).where(ifGone(eq(schema.passwordResets.userId, me.id))),
      // Administrators' internal notes about the member (sanction reasons stay in the audit log).
      db.delete(schema.adminNotes).where(ifGone(eq(schema.adminNotes.userId, me.id))),
      // Days the member was active (operations statistics; the day totals already counted stay).
      db.delete(schema.activeDays).where(ifGone(eq(schema.activeDays.userId, me.id))),
      // The member's referral code stops working. Their referrals stay (ledger rows name them) but close: as the new
      // member, sides not paid yet are not paid; as the referrer, their side is skipped (the new member is still paid).
      db.delete(schema.referralCodes).where(ifGone(eq(schema.referralCodes.userId, me.id))),
      // The member's own bookmarks, tags and memos on hands (the hands themselves stay, below).
      db.delete(schema.handNotes).where(ifGone(eq(schema.handNotes.userId, me.id))),
      // Notes about players: the ones the member wrote, and the ones other members wrote about them.
      db.delete(schema.playerNotes).where(ifGone(or(eq(schema.playerNotes.userId, me.id), eq(schema.playerNotes.subjectId, me.id)))),
      // Account settings and favourite tables, with what a reset kept to undo it.
      db.delete(schema.userSettings).where(ifGone(eq(schema.userSettings.userId, me.id))),
      // Push: the account's choices, every browser registered for it, and pushes not sent yet. The consent history
      // (notification_consents: what was agreed or withdrawn, and when) stays under the pseudonymous id, as evidence of
      // consent; how long it is kept is an open legal question (docs/PRIVACY_OPERATIONS.md).
      db.delete(schema.notificationSettings).where(ifGone(eq(schema.notificationSettings.userId, me.id))),
      db.delete(schema.pushSubscriptions).where(ifGone(eq(schema.pushSubscriptions.userId, me.id))),
      db.delete(schema.notificationEvents).where(ifGone(eq(schema.notificationEvents.userId, me.id))),
      // The notification inbox: the account's items, and other members' items about it (a request, a message).
      db.delete(schema.notifications).where(ifGone(or(eq(schema.notifications.userId, me.id), eq(schema.notifications.actorId, me.id)))),
      db
        .update(schema.referrals)
        .set({
          inviteeStatus: sql`CASE invitee_status WHEN 'pending' THEN 'unpaid' ELSE invitee_status END`,
          referrerStatus: sql`CASE referrer_status WHEN 'pending' THEN 'unpaid' ELSE referrer_status END`,
          status: sql`CASE WHEN invitee_status = 'paid' OR referrer_status = 'paid' THEN 'settled' ELSE 'unpaid' END`,
          failureCode: 'invitee_deleted',
          updatedAt: Date.now(),
        })
        .where(ifGone(and(eq(schema.referrals.inviteeId, me.id), inArray(schema.referrals.status, ['pending', 'review'])))),
      db
        .update(schema.referrals)
        .set({ referrerStatus: 'skipped', failureCode: 'referrer_deleted', updatedAt: Date.now() })
        .where(ifGone(and(eq(schema.referrals.referrerId, me.id), eq(schema.referrals.referrerStatus, 'pending'), inArray(schema.referrals.status, ['pending', 'review'])))),
      // Kept, under the pseudonymous id only: chip ledger, hands and seats (integrity), posts and comments (shown as
      // a withdrawn member), and reports. A report's evidence and the audit log also keep names as they were on record.
      // See docs/PRIVACY_OPERATIONS.md.
    ] as const;
    // What the member named is read first. If another device changed that, or the nickname, before the account went,
    // nothing went: it is read again.
    const withdraw = async () => {
      for (let attempt = 1, now = u; ; attempt++) {
        const nickname = await takeNickname(db, now, ifGone);
        const [gone, renamed] = await db.batch([
          db
            .update(schema.users)
            // A VIP name color goes too (the audit log keeps who gave it).
            .set({ status: 'deleted', email: `${tomb}@deleted.invalid`, nickname: tomb.slice(0, 24), avatarUrl: null, passwordHash: 'disabled', birthDate: null, lastLoginAt: null, lastOnlineAt: null, vipColor: null, updatedAt: Date.now() })
            .where(and(eq(schema.users.id, me.id), eq(schema.users.passwordHash, u.passwordHash), nickname.asRead)),
          nickname.rooms,
          ...rest,
          ...nickname.copies,
        ]);
        if (gone.meta.changes) return renamed;
        const again = await db.query.users.findFirst({ where: eq(schema.users.id, me.id) });
        if (again?.passwordHash !== u.passwordHash) fail(400, 'invalid_credentials', 'password is incorrect');
        if (attempt === 3) fail(409, 'account_conflict', 'the account or its rooms changed meanwhile');
        now = again;
      }
    };
    const renamed = await withdraw();
    // Whoever sits in one of the rooms, or sees it in a list, reads the new name now; a room that does not answer has it
    // from its next reload.
    for (const t of renamed) {
      if (t.status === 'closed') continue;
      c.executionCtx.waitUntil(reloadRoom(c.env, t.id));
      lobbyTableChanged(c, t.id);
      adminMonitorTableChanged(c, t.id);
    }
    await destroySession(c, 'user');
    signedOut(c, { user: me.id });
    return c.json({ ok: true });
  });
