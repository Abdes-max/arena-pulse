const EMAIL_TOKEN_URL_PREFIXES = [
  '/accept-invitation/',
  '/rattacher-inscription/',
  '/reset-password/',
  '/verify-email/',
];

export function isEmailTokenUrl(path: string): boolean {
  return EMAIL_TOKEN_URL_PREFIXES.some((prefix) => path.startsWith(prefix));
}
