import { PublicTournamentDirectoryItem } from './models';

/**
 * Registration band of a tournament search card: "Inscriptions ouvertes
 * (12/15)", "Complet (16/16)" (full: shown in red) or "Inscriptions
 * ouvertes" when unlimited, followed by "· U11 complet" when one category
 * is already full, plus the price; nulls when not taking
 * registrations. Shared by apps/web and apps/mobile (registrationCard.* keys).
 */
export function registrationCard(
  item: Pick<PublicTournamentDirectoryItem, 'registration'>,
  translate: (key: string, params?: Record<string, unknown>) => string,
  lang: string,
): { label: string | null; price: string | null; full: boolean } {
  const registration = item.registration;
  if (!registration) {
    return { label: null, price: null, full: false };
  }
  const { taken, total } = registration;
  const full = total !== null && taken >= total;
  const label = full
    ? translate('registrationCard.full', { taken, total })
    : total !== null
      ? translate('registrationCard.open', { taken, total })
      : translate('registrationCard.openNoLimit');
  // One category already full while others still have room: said next to
  // the count, so a team of that category doesn't think there is a place.
  const fullCategories = full ? [] : (registration.fullCategories ?? []);
  const labelWithCategories = fullCategories.length
    ? `${label} · ${translate('registrationCard.categoryFull', {
        names: fullCategories.join(', '),
      })}`
    : label;
  const price =
    registration.feeCents !== null
      ? new Intl.NumberFormat(lang, { style: 'currency', currency: registration.currency }).format(
          registration.feeCents / 100,
        )
      : null;
  return { label: labelWithCategories, price, full };
}
