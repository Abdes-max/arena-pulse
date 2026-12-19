import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * The permission keys an endpoint actually checks (@RequireTournamentPermission).
 * The catalog also holds older keys nothing enforces (MANAGE_LAYOUT,
 * MANAGE_DESIGN...): offering them would let an organizer tick a box that
 * changes nothing, so list() leaves them out.
 */
export const ACTIVE_PERMISSION_KEYS = [
  'MANAGE_GENERAL',
  'MANAGE_PARTICIPANTS',
  'MANAGE_PHASES',
  'MANAGE_SCHEDULE',
  'MANAGE_SCORES',
] as const;

@Injectable()
export class PermissionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const permissions = await this.prisma.permission.findMany({
      where: { key: { in: [...ACTIVE_PERMISSION_KEYS] } },
      orderBy: { position: 'asc' },
    });
    return permissions.map((permission) => ({
      id: permission.id,
      key: permission.key,
      label: permission.label,
    }));
  }

  /** Resolves permission keys (e.g. "MANAGE_SCORES") to their row ids, rejecting unknown keys. */
  async resolveKeysToIds(keys: string[]): Promise<string[]> {
    if (keys.length === 0) {
      return [];
    }
    const permissions = await this.prisma.permission.findMany({
      where: { key: { in: keys } },
    });
    const foundKeys = new Set(permissions.map((permission) => permission.key));
    const unknownKeys = keys.filter((key) => !foundKeys.has(key));
    if (unknownKeys.length > 0) {
      throw new BadRequestException(
        `Clés de permission inconnues : ${unknownKeys.join(', ')}`,
      );
    }
    return permissions.map((permission) => permission.id);
  }
}
