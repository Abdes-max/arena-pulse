import { PublicTournamentDirectoryItem } from './models';

/**
 * Registration band of a tournament search card: "Inscriptions ouvertes ·
 * 3 places dispo", "Complet (16/16)" (full: shown in red) or "Inscriptions
 * ouvertes" when unlimited, plus the price; nulls when not taking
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
  const left = total !== null ? total - taken : null;
  const label = full
    ? translate('registrationCard.full', { taken, total })
    : left !== null
      ? translate(left === 1 ? 'registrationCard.openOne' : 'registrationCard.open', {
          left,
          taken,
          total,
        })
      : translate('registrationCard.openNoLimit');
  const price =
    registration.feeCents !== null
      ? new Intl.NumberFormat(lang, { style: 'currency', currency: registration.currency }).format(
          registration.feeCents / 100,
        )
      : null;
  return { label, price, full };
}
