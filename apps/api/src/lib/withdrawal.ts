/**
 * What others read of a member's nickname apart from the account itself, and what a withdrawal puts there instead
 * (POST /api/auth/me/delete): the names of the rooms and private tournaments they made, the copies of those names (an
 * invitation, an inbox item, a notice to the entrants), and the referral notices that name them to somebody else.
 * What keeps a nickname on purpose: docs/PRIVACY_OPERATIONS.md section 3.
 */
import { schema, type Db } from '@jc/db';
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { notices } from './notices';

const LOCALES = ['ko', 'en'] as const;

/** The name the site proposes for a room (the web app's room.defaultName), whatever the member was called that day. */
const PROPOSED = /^[\p{L}\p{N}_]{2,16}(?:님의 방|'s room)$/u;

/**
 * Whether the name a member gave a room holds their nickname, in either case. Where it begins or ends with a Latin
 * letter or a digit it counts as a word of its own only ("ace" is not in "Space race", nor "77" in "1977"); Hangul
 * joins the next word without a space, so there it counts wherever it stands. A nickname has letters, digits and _
 * only (NICKNAME_RE), so it is its own pattern.
 */
function namesMember(name: string, nickname: string): boolean {
  const same = (edge: string) => (/\p{Script=Latin}/u.test(edge) ? '\\p{Script=Latin}' : /\p{N}/u.test(edge) ? '\\p{N}' : '[]');
  return PROPOSED.test(name) || new RegExp(`(?<!${same(nickname.at(0)!)})${nickname}(?!${same(nickname.at(-1)!)})`, 'iu').test(name);
}

/** The first line of a referral notice, the one that names the other member. */
const toldLine = (locale: 'ko' | 'en', side: 'referrer' | 'invitee', other: string | null) => notices(locale).referralPaid(side, 0, other).body.split('\n')[0]!;

/** A referral notice with nobody named in it: the language it was sent in and the amount stay. */
const unnamed = (side: 'referrer' | 'invitee') =>
  sql`CASE title WHEN ${notices('en').referralPaid(side, 0, null).title} THEN ${toldLine('en', side, null)} ELSE ${toldLine('ko', side, null)} END || substr(body, instr(body, char(10)))`;

/**
 * The statements of a withdrawal that take the nickname away, each behind `ifGone` (the account went). `rooms` gives
 * back the tables it renamed, for whoever is looking at one; `copies` go after it. They rename what was read here, so
 * the account goes only `asRead`: with this nickname, and no room or private tournament opened or renamed since.
 */
export async function takeNickname(db: Db, u: { id: string; nickname: string; locale: 'ko' | 'en' }, ifGone: (where: SQL | undefined) => SQL | undefined) {
  // [id, name] of each, as one text: read once, and compared by SQLite with what it would read now.
  const madeNow = sql`(SELECT json_group_array(json_array(id, name)) FROM (SELECT id, name FROM ${schema.tables} WHERE created_by = ${u.id} AND room_type = 'member' ORDER BY id))`;
  // A tournament that carries its template's name was not named by the member.
  const hostedNow = sql`(SELECT json_group_array(json_array(id, name)) FROM (SELECT tn.id, tn.name FROM ${schema.tournaments} tn WHERE tn.host_id = ${u.id} AND tn.is_private = 1
    AND tn.name IS NOT (SELECT tt.name FROM tournament_templates tt WHERE tt.id = tn.template_id) ORDER BY tn.id))`;
  const { made, hosted } = await db.get<{ made: string; hosted: string }>(sql`SELECT ${madeNow} AS made, ${hostedNow} AS hosted`);
  /**
   * Those of them named after the member that still have the name just read (another request for the same withdrawal may
   * have been first), as one bound value however many there are.
   */
  const named = (table: typeof schema.tables | typeof schema.tournaments, all: string) => {
    const read = Object.fromEntries((JSON.parse(all) as [id: string, name: string][]).filter(([, name]) => namesMember(name, u.nickname)));
    return sql`(SELECT r.id FROM json_each(${JSON.stringify(read)}) j CROSS JOIN ${table} r ON r.id = j.key AND r.name = j.value)`;
  };
  const rooms = named(schema.tables, made);
  const cups = named(schema.tournaments, hosted);
  const ownRooms = sql`(SELECT id FROM tables WHERE created_by = ${u.id} AND room_type = 'member')`;
  const name = notices(u.locale).withdrawnRoom;

  return {
    asRead: and(eq(schema.users.nickname, u.nickname), sql`${madeNow} = ${made}`, sql`${hostedNow} = ${hosted}`),
    rooms: db
      .update(schema.tables)
      // A change to an open room moves its time, which orders the lobby's cards and guards an operator's edit. A closed
      // room shows it as the time it closed.
      .set({ name, updatedAt: sql`CASE WHEN status = 'closed' THEN updated_at ELSE ${Date.now()} END` })
      .where(ifGone(or(sql`${schema.tables.id} IN ${rooms}`, sql`${schema.tables.id} IN (SELECT table_id FROM tournaments WHERE id IN ${cups})`)))
      .returning({ id: schema.tables.id, status: schema.tables.status }),
    copies: [
      // Notices to the entrants quote the tournament's name (tournamentNotice), so they come before the name itself.
      db
        .update(schema.messages)
        .set({ body: sql`replace(body, '''' || (SELECT tn.name FROM tournaments tn WHERE tn.id = substr(messages.id, 4, 12)) || '''', ${`'${name}'`})` })
        .where(
          ifGone(
            sql`${schema.messages.id} IN (SELECT 'tn:' || e.tournament_id || ':' || k.value || ':' || e.user_id
              FROM tournament_entries e, json_each('["started","cancelled","aborted"]') k WHERE e.tournament_id IN ${cups})`,
          ),
        ),
      // The version moves too: whoever read the old name (a start, an operator) reads again before they write it anywhere.
      db
        .update(schema.tournaments)
        .set({ name, version: sql`version + 1`, updatedAt: Date.now() })
        .where(ifGone(sql`${schema.tournaments.id} IN ${cups}`)),
      // Invitations and inbox items keep what a room was called when they were written: all of the member's rooms, as one
      // renamed since may still have the nickname there. They read what the room is called now.
      ...(made !== '[]'
        ? [
            db
              .update(schema.directMessages)
              .set({ body: sql`(SELECT t.name FROM tables t WHERE t.id = direct_messages.table_id)` })
              .where(ifGone(and(eq(schema.directMessages.kind, 'invite'), sql`${schema.directMessages.tableId} IN ${ownRooms}`))),
            db
              .update(schema.notifications)
              .set({ params: sql`json_set(params, CASE kind WHEN 'invite' THEN '$.table' ELSE '$.name' END, (SELECT t.name FROM tables t WHERE t.id = notifications.ref))` })
              .where(ifGone(and(inArray(schema.notifications.kind, ['invite', 'friend_table']), sql`${schema.notifications.ref} IN ${ownRooms}`))),
          ]
        : []),
      // To those the member invited: the one notice that names who invited them, whatever the member was called then.
      db
        .update(schema.messages)
        .set({ body: unnamed('invitee') })
        .where(
          ifGone(
            and(
              sql`${schema.messages.userId} IN (SELECT invitee_id FROM referrals WHERE referrer_id = ${u.id})`,
              isNull(schema.messages.senderId),
              or(...LOCALES.map((l) => sql`instr(body, ${toldLine(l, 'invitee', '|').split('|')[0]!}) = 1`)),
            ),
          ),
        ),
      // To whoever invited the member, among notices about others they invited: by its id (notify in lib/referral.ts), or
      // by the nickname where it was sent before notices had one (with another's id it names somebody called the same).
      db
        .update(schema.messages)
        .set({ body: unnamed('referrer') })
        .where(
          ifGone(
            and(
              sql`${schema.messages.userId} = (SELECT referrer_id FROM referrals WHERE invitee_id = ${u.id})`,
              isNull(schema.messages.senderId),
              or(
                sql`${schema.messages.id} = (SELECT 'rf:' || r.id || ':referrer' FROM referrals r WHERE r.invitee_id = ${u.id})`,
                and(
                  sql`substr(${schema.messages.id}, 1, 3) <> 'rf:'`,
                  or(...LOCALES.map((l) => sql`instr(body, ${`${toldLine(l, 'referrer', u.nickname)}\n`}) = 1`)),
                ),
              ),
            ),
          ),
        ),
    ],
  };
}
