/**
 * Account settings kept on the server (apps/api/src/lib/settings.ts) so every device signed in to the account shows
 * them: the table look and aids, and the favourite tables. What belongs to one device stays there (sound and whether
 * the browser may play it, recently opened tables, the install offer); the language was already the account's.
 */

/** Table looks: the same list as THEMES in @jc/ui (a web unit test keeps the two equal). */
export const SETTINGS_THEMES = ['royal', 'emerald', 'crimson', 'sapphire'] as const;
export const SETTINGS_AMOUNT_UNITS = ['chips', 'bb'] as const;
/**
 * Colour vision modes (packages/ui/src/styles.css `[data-cv]`): the meaning colours (success, danger, warning, info),
 * the suits and the action buttons switch to colours told apart in that mode. Independent of the theme, the four-colour
 * deck, the beginner aids and reduced motion.
 */
export const SETTINGS_COLOR_VISIONS = ['normal', 'protan', 'deutan', 'tritan', 'highContrast'] as const;
export type ColorVision = (typeof SETTINGS_COLOR_VISIONS)[number];
/** The friends list order: by status (online, away, offline) or by the newest message. */
export const SETTINGS_FRIEND_SORTS = ['presence', 'recent'] as const;
/**
 * How a showdown plays on this account's screens (packages/types/src/pace.ts): the whole scene, a shorter one without
 * the title and the winner's banner, or the result at once. The room's time between hands is the same for all.
 */
export const SETTINGS_SHOWDOWN_MODES = ['cinematic', 'standard', 'fast'] as const;
export type ShowdownMode = (typeof SETTINGS_SHOWDOWN_MODES)[number];

const YES_NO = [true, false] as const;
/**
 * Every synced setting with the values it can have: the one list of them. The server's `SyncedPrefsSchema`
 * (settings-schemas.ts) is made from it, and a page checks what it has stored against it before the first paint, without
 * zod (`syncedPrefOk`).
 */
export const SYNCED_PREF_VALUES = {
  theme: SETTINGS_THEMES,
  fourColor: YES_NO,
  /** A second tap for fold-when-check-is-free, large calls and all-in. */
  confirmRisky: YES_NO,
  /** Beginner aids at the table. */
  beginner: YES_NO,
  /**
   * No longer used: auto-muck always applies at every table and the setting is gone from the page. Kept so a save from
   * an older page (which still sends it) is accepted; nothing reads it.
   */
  autoMuck: YES_NO,
  amountUnit: SETTINGS_AMOUNT_UNITS,
  /** Quick emoji reactions shown and sent. */
  reactions: YES_NO,
  colorVision: SETTINGS_COLOR_VISIONS,
  friendSort: SETTINGS_FRIEND_SORTS,
  /** A short vibration when it becomes my turn to act (where the device can vibrate). */
  turnVibrate: YES_NO,
  /**
   * My current hand at the table (my own cards and the board shown so far: the starting hand's name before the flop, the
   * made hand after). Shown with the beginner aids too, once.
   */
  showHand: YES_NO,
  showdownMode: SETTINGS_SHOWDOWN_MODES,
  /** The winner's banner and the effects of a strong winning hand. */
  winEffects: YES_NO,
  /** Table chat lines as speech bubbles by the seats (the chat panel has them either way). */
  chatBubbles: YES_NO,
};
export type SyncedPrefs = { [K in keyof typeof SYNCED_PREF_VALUES]: (typeof SYNCED_PREF_VALUES)[K][number] };
export type SyncedPrefKey = keyof SyncedPrefs;
export const SYNCED_PREF_KEYS = Object.keys(SYNCED_PREF_VALUES) as SyncedPrefKey[];
/** Whether setting `k` can have the value `v`. */
export const syncedPrefOk = (k: SyncedPrefKey, v: unknown) => (SYNCED_PREF_VALUES[k] as readonly unknown[]).includes(v);
/** What a device shows for a setting the account has no value for. */
export const SYNCED_PREF_DEFAULTS: SyncedPrefs = { theme: 'royal', fourColor: false, confirmRisky: true, beginner: false, autoMuck: false, amountUnit: 'chips', reactions: true, colorVision: 'normal', friendSort: 'presence', turnVibrate: false, showHand: true, showdownMode: 'cinematic', winEffects: true, chatBubbles: true };

/** Most favourite tables an account keeps (the newest win). */
export const SETTINGS_FAV_MAX = 50;
/** The stored format; a row of another version is read through a migration (none yet). */
export const SETTINGS_SCHEMA_VERSION = 1;
/** How long ago a change sent now may say it was made (a device offline longer counts it as made this long ago). */
export const SETTINGS_MAX_AGO_MS = 30 * 86_400_000;
/** An administrator's reset can be undone this long, while the member has changed nothing since. */
export const SETTINGS_RESTORE_MS = 7 * 86_400_000;

/** GET/PUT /api/me/settings. */
export interface SettingsDto {
  /** Raised by an administrator's reset or restore: a device holding another epoch drops what it has not saved. */
  epoch: number;
  /** Raised by every change; a save names the one it was made over (`base`). 0 before the first save. */
  rev: number;
  /** The settings the account has a value for (the rest show the default). */
  prefs: Partial<SyncedPrefs>;
  /** Favourite table ids, newest first. */
  fav: string[];
  updatedAt: number | null;
}

export interface SettingsSaveResult {
  settings: SettingsDto;
  /** Settings and tables sent that a newer change on another device kept (the account's value is in `settings`). */
  kept: string[];
}

/** An administrator's view of a member's settings: never their values, only what diagnosing a problem needs. */
export interface AdminSettingsDiagDto {
  member: { nickname: string; role: string; status: string };
  /** False when the account never saved settings (its devices show defaults or what each had before). */
  exists: boolean;
  rev: number;
  epoch: number;
  schemaVersion: number | null;
  /** How many settings the account has a value for, of SYNCED_PREF_KEYS. */
  fields: number;
  favourites: number;
  updatedAt: number | null;
  /** The member's devices last loaded or saved them (to about ten minutes). */
  syncedAt: number | null;
  reset: {
    at: number;
    by: { id: string; nickname: string | null } | null;
    /** Until when it can be undone; null when it can't be (expired, already undone, or the member changed something since). */
    restorableUntil: number | null;
    /** When it was undone. */
    restoredAt: number | null;
  } | null;
}
