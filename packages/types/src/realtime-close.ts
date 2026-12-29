/** Close codes of /ws/realtime past the standard ones. */
export const REALTIME_CLOSE = {
  /** The sign-in it was opened with is past its check: reconnect now (the API checks the session again). */
  reauth: 4000,
  /** The sign-in ended (logout, other devices signed out, password change, suspension, admin disconnect): do not reconnect. */
  signedOut: 4401,
  /** More pages of this member than a hub keeps: the oldest closes. Reconnect only when the page is used again. */
  tooMany: 4008,
} as const;
