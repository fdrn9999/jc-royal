/**
 * The path a member's profile picture is shown from (apps/api/src/routes/avatars.ts), or null without a picture.
 *
 * `v` changes with the stored address, so that a new picture is a new path for the browser. It is short on purpose:
 * very many addresses share each value, and two of one member's in a row do about once in a thousand changes.
 */
export function avatarPath(userId: string, address: string | null | undefined): string | null {
  if (!address) return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < address.length; i++) h = Math.imul(h ^ address.charCodeAt(i), 0x01000193);
  return `/api/avatars/${encodeURIComponent(userId)}?v=${((h ^ (h >>> 10) ^ (h >>> 20)) & 1023).toString(36)}`;
}
