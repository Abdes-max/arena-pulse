import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationRole } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SuperAdminOrganizationsService } from './super-admin-organizations.service';
import { SuperAdminAuditLogService } from './super-admin-audit-log.service';

// Only covers deleteOrganization/deleteOrganizationCascade (feat/173) --
// list/getDetail/suspend/reactivate have no unit spec of their own yet.
// Every fixture uses logoUrl: null so deleteLogoFile's early-return path is
// exercised without touching the real filesystem.
type PrismaMock = {
  organization: { findUnique: jest.Mock; delete: jest.Mock };
  tournament: { findMany: jest.Mock };
  team: { findMany: jest.Mock };
  tournamentSponsor: { findMany: jest.Mock };
  match: { deleteMany: jest.Mock };
  $transaction: jest.Mock;
};

function createPrismaMock(): PrismaMock {
  return {
    organization: { findUnique: jest.fn(), delete: jest.fn() },
    tournament: { findMany: jest.fn().mockResolvedValue([]) },
    team: { findMany: jest.fn().mockResolvedValue([]) },
    tournamentSponsor: { findMany: jest.fn().mockResolvedValue([]) },
    match: { deleteMany: jest.fn() },
    // Real Prisma's $transaction(ops) takes an array of already-dispatched
    // PrismaPromises and awaits them together -- mocked the same way here
    // rather than as a callback-style transaction, matching how
    // deleteOrganizationCascade actually calls it (see its match.deleteMany
    // + organization.delete pairing, added to work around the Postgres
    // cascade-ordering bug documented there).
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };
}

describe('SuperAdminOrganizationsService.deleteOrganization', () => {
  let prisma: PrismaMock;
  let auditLog: { record: jest.Mock };
  let service: SuperAdminOrganizationsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    service = new SuperAdminOrganizationsService(
      prisma as unknown as PrismaService,
      new ConfigService({}),
      auditLog as unknown as SuperAdminAuditLogService,
    );
  });

  it('rejects an invalid confirmation without deleting anything', async () => {
    prisma.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'Ada Tournaments',
    });

    await expect(
      service.deleteOrganization('org-1', 'super-admin-1', {
        confirmation: 'nope',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.organization.delete).not.toHaveBeenCalled();
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('deletes the organization and audit-logs it when confirmed', async () => {
    prisma.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'Ada Tournaments',
    });
    prisma.organization.delete.mockResolvedValue({ id: 'org-1' });
    prisma.match.deleteMany.mockResolvedValue({ count: 0 });

    // Case/whitespace-insensitive, checked as part of the same run.
    await service.deleteOrganization('org-1', 'super-admin-1', {
      confirmation: '  supprimer  ',
    });

    // Matches must be cleared before the cascading organization delete --
    // see deleteOrganizationCascade's own comment for why (a Postgres
    // cascade-ordering bug on organizations with scheduled matches).
    expect(prisma.match.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            group: {
              phase: { category: { tournament: { organizationId: 'org-1' } } },
            },
          },
          {
            knockoutBracket: {
              phase: { category: { tournament: { organizationId: 'org-1' } } },
            },
          },
        ],
      },
    });
    expect(prisma.organization.delete).toHaveBeenCalledWith({
      where: { id: 'org-1' },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        superAdminId: 'super-admin-1',
        action: 'DELETE_ORGANIZATION',
        targetType: 'Organization',
        targetId: 'org-1',
      }),
    );
  });
});

describe('SuperAdminOrganizationsService edits', () => {
  let prisma: {
    organization: { findUnique: jest.Mock; update: jest.Mock };
    organizationMember: {
      findUnique: jest.Mock;
      count: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
  };
  let auditLog: { record: jest.Mock };
  let service: SuperAdminOrganizationsService;

  const ADMIN = {
    id: 'member-1',
    organizationId: 'org-1',
    role: OrganizationRole.ORG_ADMIN,
    user: { email: 'ada@example.com' },
  };

  beforeEach(() => {
    prisma = {
      organization: { findUnique: jest.fn(), update: jest.fn() },
      organizationMember: {
        findUnique: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };
    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    service = new SuperAdminOrganizationsService(
      prisma as unknown as PrismaService,
      new ConfigService({}),
      auditLog as unknown as SuperAdminAuditLogService,
    );
  });

  it('renames an organization and logs the old and new names', async () => {
    prisma.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'FIFA Demo 1786906713565',
    });

    await expect(
      service.rename('org-1', '  TournArena Démo ', 'super-admin-1'),
    ).resolves.toEqual({ name: 'TournArena Démo' });

    expect(prisma.organization.update).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      data: { name: 'TournArena Démo' },
    });
    expect(auditLog.record).toHaveBeenCalledWith({
      superAdminId: 'super-admin-1',
      action: 'RENAME_ORGANIZATION',
      targetType: 'Organization',
      targetId: 'org-1',
      note: 'FIFA Demo 1786906713565 → TournArena Démo',
    });
  });

  it('refuses an empty name', async () => {
    prisma.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      name: 'A',
    });

    await expect(
      service.rename('org-1', '   ', 'super-admin-1'),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.organization.update).not.toHaveBeenCalled();
  });

  it('changes a member role and logs it', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue(ADMIN);
    prisma.organizationMember.count.mockResolvedValue(1);

    await expect(
      service.changeMemberRole(
        'org-1',
        'member-1',
        OrganizationRole.ORG_MEMBER,
        'super-admin-1',
      ),
    ).resolves.toEqual({ role: OrganizationRole.ORG_MEMBER });

    expect(prisma.organizationMember.update).toHaveBeenCalledWith({
      where: { id: 'member-1' },
      data: { role: OrganizationRole.ORG_MEMBER },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'CHANGE_MEMBER_ROLE',
        note: 'ada@example.com : ORG_ADMIN → ORG_MEMBER',
      }),
    );
  });

  it('keeps the last admin: no demotion, no removal', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue(ADMIN);
    prisma.organizationMember.count.mockResolvedValue(0);

    await expect(
      service.changeMemberRole(
        'org-1',
        'member-1',
        OrganizationRole.ORG_MEMBER,
        'super-admin-1',
      ),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.removeMember('org-1', 'member-1', 'super-admin-1'),
    ).rejects.toThrow(ConflictException);
    expect(prisma.organizationMember.update).not.toHaveBeenCalled();
    expect(prisma.organizationMember.delete).not.toHaveBeenCalled();
  });

  it('refuses a member of another organization', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      ...ADMIN,
      organizationId: 'org-2',
    });

    await expect(
      service.removeMember('org-1', 'member-1', 'super-admin-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('removes a member and logs who', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      ...ADMIN,
      role: OrganizationRole.ORG_MEMBER,
    });

    await service.removeMember('org-1', 'member-1', 'super-admin-1');

    expect(prisma.organizationMember.delete).toHaveBeenCalledWith({
      where: { id: 'member-1' },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'REMOVE_MEMBER',
        note: 'ada@example.com',
      }),
    );
  });
});
