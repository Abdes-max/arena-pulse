import { shortLocation } from './short-location';

describe('shortLocation', () => {
  it('keeps the postal code and the town only', () => {
    expect(shortLocation("68 Rue de l'Épine, 73160 Cognin, France")).toBe('73160 Cognin');
    expect(shortLocation('Avenue Général Leclerc, 84600 Valréas, France')).toBe('84600 Valréas');
    expect(shortLocation('13290 Aix-en-Provence, France')).toBe('13290 Aix-en-Provence');
    expect(shortLocation('Rond-point Joséphine Ferrato 13547 Aix-en-Provence')).toBe(
      '13547 Aix-en-Provence',
    );
  });

  it('falls back to the town without a postal code', () => {
    expect(shortLocation('Complexe sportif, Valréas, France')).toBe('Valréas');
    expect(shortLocation('Valréas, France')).toBe('Valréas');
    expect(shortLocation('Stade municipal, Valréas')).toBe('Valréas');
  });

  it('keeps a single-part place, and nothing when empty', () => {
    expect(shortLocation('Complexe sportif')).toBe('Complexe sportif');
    expect(shortLocation('  ')).toBeNull();
    expect(shortLocation(null)).toBeNull();
  });
});
