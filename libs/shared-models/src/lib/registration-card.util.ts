import { PublicTournamentDirectoryItem } from './models';

/**
 * Registration band of a tournament search card: "Inscriptions ouvertes
 * (12/15)", "Complet (16/16)" (full: shown in red) or "Inscriptions
 * ouvertes" when unlimited or split into several categories (no count
 * then, « Complet » once every one is full), plus the price; nulls when not taking
 * registrations. Shared by apps/web and apps/mobile (registrationCard.* keys).
 */
export function registrationCard(
  item: Pick<PublicTournamentDirectoryItem, 'registration' | 'categoryNames'>,
  translate: (key: string, params?: Record<string, unknown>) => string,
  lang: string,
): { label: string | null; price: string | null; full: boolean } {
  const registration = item.registration;
  if (!registration) {
    return { label: null, price: null, full: false };
  }
  const { taken, total } = registration;
  const full = total !== null && taken >= total;
  // Several categories: the overall count would mislead (one category can be
  // full while the total still shows room), so no number -- just open/full.
  const severalCategories = (item.categoryNames?.length ?? 0) > 1;
  const label = full
    ? severalCategories
      ? translate('registrationCard.fullNoCount')
      : translate('registrationCard.full', { taken, total })
    : total !== null && !severalCategories
      ? translate('registrationCard.open', { taken, total })
      : translate('registrationCard.openNoLimit');
  const price =
    registration.feeCents !== null
      ? new Intl.NumberFormat(lang, { style: 'currency', currency: registration.currency }).format(
          registration.feeCents / 100,
        )
      : null;
  return { label, price, full };
}
