import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { hashPassword, hashToken, verifyPassword } from '../../common/utils/password.util';
import type { AuthPrincipal } from '../../common/auth/auth-principal.interface';
import type { LoginDto, RegisterCustomerDto } from './dto/auth.dto';

const ACCESS_EXPIRES_IN = '15m';
const REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async registerCustomer(dto: RegisterCustomerDto) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.customer.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('Email address is already registered');
    }

    const passwordHash = await hashPassword(dto.password);
    const customer = await this.prisma.customer.create({
      data: {
        email,
        phone: dto.phone?.trim() ?? null,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        passwordHash,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        phone: true,
        status: true,
        createdAt: true,
      },
    });

    const principal: AuthPrincipal = {
      sub: customer.id,
      actorType: 'CUSTOMER',
      email: customer.email,
      roles: ['customer'],
      permissions: [],
    };
    const tokens = await this.issueTokens(principal, { customerId: customer.id });

    return { user: customer, ...tokens };
  }

  async loginCustomer(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const customer = await this.prisma.customer.findUnique({ where: { email } });
    if (!customer || customer.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid email or password');
    }

    const valid = await verifyPassword(dto.password, customer.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const principal: AuthPrincipal = {
      sub: customer.id,
      actorType: 'CUSTOMER',
      email: customer.email,
      roles: ['customer'],
      permissions: [],
    };
    const tokens = await this.issueTokens(principal, { customerId: customer.id });

    return {
      user: {
        id: customer.id,
        email: customer.email,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
        status: customer.status,
      },
      ...tokens,
    };
  }

  async loginAdmin(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const admin = await this.prisma.adminUser.findUnique({
      where: { email },
      include: {
        roleAssignments: {
          include: {
            role: {
              include: {
                permissions: {
                  include: { permission: true },
                },
              },
            },
          },
        },
      },
    });

    if (!admin || admin.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid credentials');
    }

    const valid = await verifyPassword(dto.password, admin.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const roles = admin.roleAssignments.map((ra) => ra.role.slug);
    const permissions = Array.from(
      new Set(
        admin.roleAssignments.flatMap((ra) => ra.role.permissions.map((rp) => rp.permission.key)),
      ),
    );

    await this.prisma.adminUser.update({
      where: { id: admin.id },
      data: { lastLoginAt: new Date() },
    });

    const principal: AuthPrincipal = {
      sub: admin.id,
      actorType: 'ADMIN',
      email: admin.email,
      roles,
      permissions,
    };
    const tokens = await this.issueTokens(principal, { adminUserId: admin.id });

    return {
      admin: {
        id: admin.id,
        email: admin.email,
        fullName: admin.fullName,
        roles,
        permissions,
      },
      ...tokens,
    };
  }

  async rotateRefreshToken(rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Revoke previous token (single-use rotation)
    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    if (stored.adminUserId) {
      const admin = await this.prisma.adminUser.findUnique({
        where: { id: stored.adminUserId },
        include: {
          roleAssignments: {
            include: {
              role: { include: { permissions: { include: { permission: true } } } },
            },
          },
        },
      });
      if (!admin || admin.status !== 'ACTIVE') {
        throw new UnauthorizedException('Admin account inactive');
      }
      const roles = admin.roleAssignments.map((ra) => ra.role.slug);
      const permissions = Array.from(
        new Set(
          admin.roleAssignments.flatMap((ra) => ra.role.permissions.map((rp) => rp.permission.key)),
        ),
      );
      return this.issueTokens(
        { sub: admin.id, actorType: 'ADMIN', email: admin.email, roles, permissions },
        { adminUserId: admin.id },
      );
    }

    if (stored.customerId) {
      const customer = await this.prisma.customer.findUnique({ where: { id: stored.customerId } });
      if (!customer || customer.status !== 'ACTIVE') {
        throw new UnauthorizedException('Customer account inactive');
      }
      return this.issueTokens(
        {
          sub: customer.id,
          actorType: 'CUSTOMER',
          email: customer.email,
          roles: ['customer'],
          permissions: [],
        },
        { customerId: customer.id },
      );
    }

    throw new UnauthorizedException('Orphaned refresh token');
  }

  async revokeRefreshToken(rawToken: string): Promise<void> {
    const tokenHash = hashToken(rawToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issueTokens(
    principal: AuthPrincipal,
    owner: { adminUserId?: string; customerId?: string },
  ) {
    const accessToken = await this.jwtService.signAsync(principal, {
      secret: this.config.get('JWT_SECRET', { infer: true }),
      expiresIn: ACCESS_EXPIRES_IN,
    });

    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        tokenHash: hashToken(refreshToken),
        adminUserId: owner.adminUserId ?? null,
        customerId: owner.customerId ?? null,
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      },
    });

    return { accessToken, refreshToken };
  }
}
