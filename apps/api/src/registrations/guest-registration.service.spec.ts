import { GuestRegistrationService } from './guest-registration.service';

describe('GuestRegistrationService', () => {
  it('removes expired unconfirmed personal data when the service starts', async () => {
    const prisma = {
      pendingGuestRegistration: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new GuestRegistrationService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await service.onModuleInit();
    expect(prisma.pendingGuestRegistration.deleteMany).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });

  it('keeps a guest request out of registrations until the email link is confirmed', async () => {
    const prisma = {
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'user-1' }),
        delete: jest.fn(),
      },
      pendingGuestRegistration: {
        create: jest.fn().mockResolvedValue({ id: 'pending-1' }),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({
          id: 'pending-1',
          email: 'manager@example.com',
          slug: 'cup',
          categoryId: 'cat-1',
          payload: {
            teamName: 'Team',
            managerEmail: 'manager@example.com',
            managerPhone: '0600000000',
          },
          expiresAt: new Date(Date.now() + 60_000),
        }),
        delete: jest.fn(),
      },
    };
    const registrations = {
      getRegistrationInfo: jest.fn().mockResolvedValue({
        open: true,
        participantType: 'TEAM',
        categories: [{ id: 'cat-1' }],
      }),
      createForPlayer: jest.fn().mockResolvedValue({ registrationId: 'reg-1' }),
    };
    const service = new GuestRegistrationService(
      prisma as never,
      registrations as never,
      { hash: jest.fn().mockResolvedValue('hashed') } as never,
      { sendInfoEmail: jest.fn() } as never,
      { get: jest.fn().mockReturnValue('http://localhost:4200') } as never,
    );
    await service.request('cup', 'cat-1', {
      teamName: 'Team',
      managerEmail: 'manager@example.com',
      managerPhone: '0600000000',
    });
    expect(prisma.pendingGuestRegistration.create).toHaveBeenCalled();
    expect(registrations.createForPlayer).not.toHaveBeenCalled();
    const confirmed = await service.confirm('token');
    expect(confirmed.tournamentSlug).toBe('cup');
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
    expect(registrations.createForPlayer).toHaveBeenCalledWith(
      'cup',
      'cat-1',
      'user-1',
      {
        teamName: 'Team',
        managerEmail: 'manager@example.com',
        managerPhone: '0600000000',
      },
    );
    expect(prisma.pendingGuestRegistration.delete).toHaveBeenCalledWith({
      where: { id: 'pending-1' },
    });
  });
});
