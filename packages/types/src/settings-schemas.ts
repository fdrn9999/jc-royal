import { z } from 'zod';
import {
  SETTINGS_AMOUNT_UNITS,
  SETTINGS_COLOR_VISIONS,
  SETTINGS_FAV_MAX,
  SETTINGS_FRIEND_SORTS,
  SETTINGS_SHOWDOWN_MODES,
  SETTINGS_THEMES,
  SYNCED_PREF_KEYS,
  SYNCED_PREF_VALUES,
  type SyncedPrefKey,
  type SyncedPrefs,
} from './settings';

const valueOf = (k: SyncedPrefKey) => {
  const values: readonly (string | boolean)[] = SYNCED_PREF_VALUES[k];
  return typeof values[0] === 'boolean' ? z.boolean() : z.enum(values as readonly string[]);
};
export const SyncedPrefsSchema = z.object(Object.fromEntries(SYNCED_PREF_KEYS.map((k) => [k, valueOf(k)])) as unknown as { [K in SyncedPrefKey]: z.ZodType<SyncedPrefs[K]> });

/** Milliseconds since the change was made on the device: the server dates it by its own clock, so device clocks don't matter. */
const ago = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const change = <T extends z.ZodType>(v: T) => z.object({ v, ago }).strict().optional();
const tableId = z.string().min(1).max(64);

/**
 * PUT /api/me/settings. Each setting and favourite sent is taken unless the account has a newer change for it (made
 * later on another device): the newest change wins, one setting or table at a time. `legacy` is what this device had
 * before settings were kept on the account: it only fills settings and tables the account has nothing for, and only
 * while no administrator has reset the account's settings (epoch 0). An `epoch` other than the account's is refused
 * (409 settings_reset, with the account's settings in details). `fails`: attempts that failed on the device since its
 * last answer (counted for operations statistics). `user`: the account the device made the changes in; another account
 * signed in meanwhile (in another tab) is refused (409 settings_account), so one account's changes never reach another.
 */
export const SettingsSaveSchema = z
  .object({
    user: z.string().min(1).max(64),
    epoch: z.number().int().min(0),
    base: z.number().int().min(0),
    prefs: z
      .object({
        theme: change(z.enum(SETTINGS_THEMES)),
        fourColor: change(z.boolean()),
        confirmRisky: change(z.boolean()),
        beginner: change(z.boolean()),
        autoMuck: change(z.boolean()),
        amountUnit: change(z.enum(SETTINGS_AMOUNT_UNITS)),
        reactions: change(z.boolean()),
        colorVision: change(z.enum(SETTINGS_COLOR_VISIONS)),
        friendSort: change(z.enum(SETTINGS_FRIEND_SORTS)),
        turnVibrate: change(z.boolean()),
        showHand: change(z.boolean()),
        showdownMode: change(z.enum(SETTINGS_SHOWDOWN_MODES)),
        winEffects: change(z.boolean()),
        chatBubbles: change(z.boolean()),
      })
      .strict()
      .optional(),
    fav: z
      .array(z.object({ id: tableId, on: z.boolean(), ago }).strict())
      .max(SETTINGS_FAV_MAX * 2)
      .optional(),
    legacy: z
      .object({ prefs: SyncedPrefsSchema.partial().strict().optional(), fav: z.array(tableId).max(SETTINGS_FAV_MAX).optional() })
      .strict()
      .optional(),
    fails: z.number().int().min(0).max(1_000).optional(),
  })
  .strict();
export type SettingsSave = z.infer<typeof SettingsSaveSchema>;
