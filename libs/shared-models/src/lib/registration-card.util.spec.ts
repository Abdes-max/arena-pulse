import { registrationCard } from './registration-card.util';

const translate = (key: string, params?: Record<string, unknown>) =>
  `${key}${params ? ' ' + JSON.stringify(params) : ''}`;
const reg = (taken: number, total: number | null) => ({
  registration: { taken, total, feeCents: null, currency: 'eur' },
});

describe('registrationCard', () => {
  it('shows the places left while open', () => {
    expect(registrationCard(reg(13, 16), translate, 'fr')).toEqual({
      label: 'registrationCard.open {"left":3,"taken":13,"total":16}',
      price: null,
      full: false,
    });
  });

  it('uses the singular for one place left', () => {
    expect(registrationCard(reg(15, 16), translate, 'fr').label).toContain(
      'registrationCard.openOne',
    );
  });

  it('flags a full tournament with its count', () => {
    expect(registrationCard(reg(16, 16), translate, 'fr')).toEqual({
      label: 'registrationCard.full {"taken":16,"total":16}',
      price: null,
      full: true,
    });
  });

  it('no count without a limit, nothing when not taking registrations', () => {
    expect(registrationCard(reg(4, null), translate, 'fr').label).toBe(
      'registrationCard.openNoLimit',
    );
    expect(registrationCard({ registration: null }, translate, 'fr')).toEqual({
      label: null,
      price: null,
      full: false,
    });
  });
});
