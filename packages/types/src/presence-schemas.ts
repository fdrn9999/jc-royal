import { z } from 'zod';
import { PRESENCE_MODES } from './presence';

/** What a view names, for the push that would show what the member is already looking at (a conversation). */
const view = z
  .string()
  .max(80)
  .regex(/^[a-z]+:[A-Za-z0-9_-]{1,64}$/)
  .optional();

/** POST /api/me/presence/heartbeat. `idleMs`: since the member last did something on this device. */
export const PresenceBeatSchema = z
  .object({
    conn: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
    idleMs: z.number().int().min(0).max(24 * 3_600_000),
    visible: z.boolean(),
    view,
  })
  .strict();
export type PresenceBeat = z.infer<typeof PresenceBeatSchema>;

/** POST /api/me/presence/leave: this device signs off (page closed). */
export const PresenceLeaveSchema = z.object({ conn: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/) }).strict();

/** PUT /api/me/presence. */
export const PresenceModeSchema = z.object({ mode: z.enum(PRESENCE_MODES) }).strict();
