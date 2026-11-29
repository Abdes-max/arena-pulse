import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { CreateRegistrationDto } from './create-registration.dto';

describe('CreateRegistrationDto', () => {
  it('rejects a phone number made only of whitespace', () => {
    const dto = Object.assign(new CreateRegistrationDto(), {
      teamName: 'Team',
      managerEmail: 'manager@example.com',
      managerPhone: '      ',
    });
    expect(
      validateSync(dto).some((error) => error.property === 'managerPhone'),
    ).toBe(true);
  });
});
