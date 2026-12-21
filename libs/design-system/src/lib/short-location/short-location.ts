/**
 * The short place of a tournament card: postal code and town only
 * (« 68 Rue de l'Épine, 73160 Cognin, France » → « 73160 Cognin »).
 * Without a postal code: the town, i.e. the part before the country
 * (« Complexe sportif, Valréas, France » → « Valréas »); a single-part
 * place (« Complexe sportif ») is kept as is.
 */
export function shortLocation(location: string | null | undefined): string | null {
  const text = location?.trim();
  if (!text) {
    return null;
  }
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const withPostcode = parts.find((part) => /\b\d{4,5}\s+\S/.test(part));
  if (withPostcode) {
    return withPostcode.replace(/^.*?(\d{4,5}\s+)/, '$1');
  }
  if (parts.length >= 3) {
    return parts[parts.length - 2];
  }
  if (parts.length === 2) {
    // « Valréas, France » → the town; « Stade X, Valréas » → the town too.
    return /^(france|belgique|suisse|españa|espagne|italia|italie|deutschland|allemagne|portugal|luxembourg|maroc|tunisie|algérie)$/i.test(
      parts[1],
    )
      ? parts[0]
      : parts[1];
  }
  return text;
}
