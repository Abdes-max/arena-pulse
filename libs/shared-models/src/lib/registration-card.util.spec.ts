import { registrationCard } from './registration-card.util';

const translate = (key: string, params?: Record<string, unknown>) =>
  `${key}${params ? ' ' + JSON.stringify(params) : ''}`;
const reg = (taken: number, total: number | null) => ({
  registration: { taken, total, feeCents: null, currency: 'eur' },
});

describe('registrationCard', () => {
  it('shows the places taken out of the total while open', () => {
    expect(registrationCard(reg(12, 15), translate, 'fr')).toEqual({
      label: 'registrationCard.open {"taken":12,"total":15}',
      price: null,
      full: false,
    });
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

  it('names a category already full while the tournament still has room', () => {
    const item = {
      registration: {
        taken: 10,
        total: 16,
        feeCents: null,
        currency: 'eur',
        fullCategories: ['U11'],
      },
    };
    expect(registrationCard(item, translate, 'fr').label).toBe(
      'registrationCard.open {"taken":10,"total":16} · registrationCard.categoryFull {"names":"U11"}',
    );
  });
});
