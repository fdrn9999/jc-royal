/** New-password policy. The API enforces it and the web forms show it as a live checklist. */
export const PASSWORD_RULES = [
  { id: 'length', test: (p: string) => p.length >= 8 },
  // Any English letter; upper and lower case are not both required.
  { id: 'letter', test: (p: string) => /[A-Za-z]/.test(p) },
  { id: 'digit', test: (p: string) => /[0-9]/.test(p) },
  { id: 'special', test: (p: string) => /[!-\/:-@\[-`{-~]/.test(p) },
] as const;
export const passwordOk = (p: string) => PASSWORD_RULES.every((r) => r.test(p));
