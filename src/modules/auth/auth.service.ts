import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { hashPassword, hashToken, verifyPassword } from '../../common/utils/password.util';
import type { AuthPrincipal } from '../../common/auth/auth-principal.interface';
import type { LoginDto, OtpSendDto, OtpVerifyDto, RegisterCustomerDto } from './dto/auth.dto';
import { OtpService, type OtpChannel } from './otp.service';

const ACCESS_EXPIRES_IN = '15m';
export const CUSTOMER_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
export const ADMIN_REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const ADMIN_SECURITY_SETTING_KEY = 'admin_security_settings';

export interface AdminSecuritySettings {
  twoFactorEnabled: boolean;
  defaultChannel: OtpChannel;
  otpRequiredOnEveryLogin: boolean;
  adminEmail: string;
  adminPhone: string | null;
}

const CUSTOMER_PUBLIC_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  status: true,
  emailVerified: true,
  phoneVerified: true,
  createdAt: true,
  addresses: {
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    take: 5,
  },
} satisfies Prisma.CustomerSelect;

type CustomerWithAddresses = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  status: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  createdAt: Date;
  addresses?: Array<{
    city?: string | null;
    street?: string | null;
    isDefault?: boolean;
  }>;
};

function formatCustomerProfile(customer: CustomerWithAddresses, fallbackCity = '', fallbackAddress = '') {
  const primaryAddress =
    customer.addresses?.find((a) => a.isDefault) ?? customer.addresses?.[0];
  return {
    id: customer.id,
    email: customer.email,
    firstName: customer.firstName,
    lastName: customer.lastName,
    fullName: `${customer.firstName} ${customer.lastName}`.trim(),
    phone: customer.phone,
    city: primaryAddress?.city ?? fallbackCity,
    address: primaryAddress?.street ?? fallbackAddress,
    addresses: customer.addresses ?? [],
    status: customer.status,
    emailVerified: customer.emailVerified,
    phoneVerified: customer.phoneVerified,
    createdAt: customer.createdAt,
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly otpService: OtpService,
  ) {}

  private async readStoredSecuritySettings(): Promise<{
    hasRecord: boolean;
    twoFactorEnabled: boolean;
    defaultChannel: OtpChannel;
    otpRequiredOnEveryLogin: boolean;
  }> {
    const setting = await this.prisma.storeSetting.findUnique({
      where: { key: ADMIN_SECURITY_SETTING_KEY },
      select: { value: true },
    });
    const envVal = this.config.get('ADMIN_2FA_ENABLED', { infer: true }).trim().toLowerCase();
    const envDefault = envVal === 'false' ? false : true;

    if (!setting || !setting.value || typeof setting.value !== 'object') {
      return {
        hasRecord: false,
        twoFactorEnabled: envDefault,
        defaultChannel: 'email',
        otpRequiredOnEveryLogin: envDefault,
      };
    }

    const raw = setting.value as Record<string, unknown>;
    const twoFactorEnabled =
      typeof raw.twoFactorEnabled === 'boolean' ? raw.twoFactorEnabled : envDefault;
    const defaultChannel: OtpChannel = raw.defaultChannel === 'sms' ? 'sms' : 'email';
    const otpRequiredOnEveryLogin =
      typeof raw.otpRequiredOnEveryLogin === 'boolean'
        ? raw.otpRequiredOnEveryLogin
        : twoFactorEnabled;

    return {
      hasRecord: true,
      twoFactorEnabled,
      defaultChannel,
      otpRequiredOnEveryLogin,
    };
  }

  async getAdminSecuritySettings(adminId: string): Promise<AdminSecuritySettings> {
    const [stored, admin] = await Promise.all([
      this.readStoredSecuritySettings(),
      this.prisma.adminUser.findUnique({
        where: { id: adminId },
        select: {
          email: true,
          phone: true,
          twoFactorEnabled: true,
          twoFactorChannel: true,
        },
      }),
    ]);
    if (!admin) {
      throw new NotFoundException('Admin account not found');
    }

    return {
      twoFactorEnabled: stored.hasRecord ? stored.twoFactorEnabled : admin.twoFactorEnabled || stored.twoFactorEnabled,
      defaultChannel:
        admin.twoFactorChannel === 'sms' || stored.defaultChannel === 'sms' ? 'sms' : 'email',
      otpRequiredOnEveryLogin: stored.otpRequiredOnEveryLogin,
      adminEmail: admin.email,
      adminPhone: admin.phone ?? null,
    };
  }

  async updateAdminSecuritySettings(
    adminId: string,
    input: {
      twoFactorEnabled?: boolean;
      defaultChannel?: OtpChannel;
      otpRequiredOnEveryLogin?: boolean;
      adminPhone?: string | null;
    },
  ): Promise<AdminSecuritySettings> {
    const current = await this.getAdminSecuritySettings(adminId);
    const nextTwoFactorEnabled = input.twoFactorEnabled ?? current.twoFactorEnabled;
    const nextChannel: OtpChannel = input.defaultChannel ?? current.defaultChannel;
    const nextOtpEveryLogin =
      input.otpRequiredOnEveryLogin ??
      (input.twoFactorEnabled !== undefined ? input.twoFactorEnabled : current.otpRequiredOnEveryLogin);
    const nextPhone =
      input.adminPhone !== undefined
        ? input.adminPhone?.trim() || null
        : current.adminPhone;

    if (nextChannel === 'sms' && nextTwoFactorEnabled && !nextPhone) {
      throw new ConflictException('يرجى إدخال رقم جوال سعودي لتفعيل التحقق عبر SMS');
    }

    await this.prisma.$transaction([
      this.prisma.storeSetting.upsert({
        where: { key: ADMIN_SECURITY_SETTING_KEY },
        update: {
          value: {
            twoFactorEnabled: nextTwoFactorEnabled,
            defaultChannel: nextChannel,
            otpRequiredOnEveryLogin: nextOtpEveryLogin,
          } as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: 'Admin 2FA & OTP security configuration',
        },
        create: {
          key: ADMIN_SECURITY_SETTING_KEY,
          value: {
            twoFactorEnabled: nextTwoFactorEnabled,
            defaultChannel: nextChannel,
            otpRequiredOnEveryLogin: nextOtpEveryLogin,
          } as unknown as Prisma.InputJsonValue,
          isPublic: false,
          description: 'Admin 2FA & OTP security configuration',
        },
      }),
      this.prisma.adminUser.update({
        where: { id: adminId },
        data: {
          twoFactorEnabled: nextTwoFactorEnabled,
          twoFactorChannel: nextChannel,
          ...(input.adminPhone !== undefined ? { phone: nextPhone } : {}),
        },
      }),
    ]);

    return this.getAdminSecuritySettings(adminId);
  }

  async registerCustomer(dto: RegisterCustomerDto) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.customer.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('Email address is already registered');
    }

    const fullParts = (dto.fullName ?? '').trim().split(/\s+/).filter(Boolean);
    const firstName = dto.firstName?.trim() || fullParts[0] || email.split('@')[0] || 'عميل';
    const lastName = dto.lastName?.trim() || fullParts.slice(1).join(' ');
    const phone = dto.phone?.trim() || null;
    const city = dto.city?.trim() || '';
    const address = dto.address?.trim() || '';

    const passwordHash = await hashPassword(dto.password);
    const customer = await this.prisma.customer.create({
      data: {
        email,
        phone,
        firstName,
        lastName,
        passwordHash,
        ...(city || address
          ? {
              addresses: {
                create: {
                  countryCode: 'SA',
                  recipient: `${firstName} ${lastName}`.trim(),
                  phone: phone ?? '0500000000',
                  city: city || 'الرياض',
                  street: address || '—',
                  isDefault: true,
                },
              },
            }
          : {}),
      },
      select: CUSTOMER_PUBLIC_SELECT,
    });

    const safeCustomer = formatCustomerProfile(customer, city, address);

    const principal: AuthPrincipal = {
      sub: customer.id,
      actorType: 'CUSTOMER',
      email: customer.email,
      roles: ['customer'],
      permissions: [],
    };
    const tokens = await this.issueTokens(principal, { customerId: customer.id });

    return { user: safeCustomer, customer: safeCustomer, ...tokens };
  }

  async loginCustomer(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const customer = await this.prisma.customer.findUnique({
      where: { email },
      include: { addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }], take: 1 } },
    });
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

    const safeCustomer = formatCustomerProfile(customer);

    return { user: safeCustomer, customer: safeCustomer, ...tokens };
  }

  async sendCustomerOtp(dto: OtpSendDto) {
    const identifier = this.otpService.normalizeAndValidateIdentifier(
      dto.channel,
      dto.identifier,
    );
    const existing =
      dto.channel === 'email'
        ? await this.prisma.customer.findUnique({ where: { email: identifier }, select: { id: true } })
        : await this.prisma.customer.findFirst({ where: { phone: identifier }, select: { id: true } });

    return this.otpService.sendChallenge({
      actorType: 'CUSTOMER',
      channel: dto.channel,
      identifier,
      customerId: existing?.id ?? null,
    });
  }

  async verifyCustomerOtp(dto: OtpVerifyDto) {
    const challenge = await this.otpService.verifyChallenge({
      actorType: 'CUSTOMER',
      channel: dto.channel,
      identifier: dto.identifier,
      challengeId: dto.challengeId,
      code: dto.code,
    });

    let customer = challenge.customerId
      ? await this.prisma.customer.findUnique({
          where: { id: challenge.customerId },
          select: CUSTOMER_PUBLIC_SELECT,
        })
      : dto.channel === 'email'
        ? await this.prisma.customer.findUnique({
            where: { email: challenge.identifier },
            select: CUSTOMER_PUBLIC_SELECT,
          })
        : await this.prisma.customer.findFirst({
            where: { phone: challenge.identifier },
            select: CUSTOMER_PUBLIC_SELECT,
          });

    if (customer && customer.status !== 'ACTIVE') {
      throw new UnauthorizedException('Customer account is inactive');
    }

    if (!customer) {
      const randomPasswordHash = await hashPassword(randomBytes(32).toString('base64url'));
      customer = await this.prisma.customer.create({
        data: {
          email:
            dto.channel === 'email'
              ? challenge.identifier
              : `${challenge.identifier}@phone.local`,
          phone: dto.channel === 'sms' ? challenge.identifier : null,
          firstName: 'عميل',
          lastName: '',
          passwordHash: randomPasswordHash,
          emailVerified: dto.channel === 'email',
          phoneVerified: dto.channel === 'sms',
        },
        select: CUSTOMER_PUBLIC_SELECT,
      });
    } else if (
      (dto.channel === 'email' && !customer.emailVerified) ||
      (dto.channel === 'sms' && !customer.phoneVerified)
    ) {
      customer = await this.prisma.customer.update({
        where: { id: customer.id },
        data:
          dto.channel === 'email' ? { emailVerified: true } : { phoneVerified: true },
        select: CUSTOMER_PUBLIC_SELECT,
      });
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
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      customer: formatCustomerProfile(customer),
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

    const security = await this.readStoredSecuritySettings();
    const shouldRequireOtp = security.hasRecord
      ? security.twoFactorEnabled || security.otpRequiredOnEveryLogin
      : admin.twoFactorEnabled || security.twoFactorEnabled;

    if (shouldRequireOtp) {
      const preferredChannel: OtpChannel =
        security.hasRecord ? security.defaultChannel : admin.twoFactorChannel === 'sms' ? 'sms' : 'email';
      const channel: OtpChannel =
        preferredChannel === 'sms' && admin.phone ? 'sms' : 'email';
      const identifier = channel === 'sms' ? admin.phone! : admin.email;
      const challenge = await this.otpService.sendChallenge({
        actorType: 'ADMIN',
        channel,
        identifier,
        adminUserId: admin.id,
      });
      return {
        requiresOtp: true as const,
        challengeId: challenge.challengeId,
        channel: challenge.channel,
        maskedDestination: challenge.maskedDestination,
        resendAfterSeconds: challenge.resendAfterSeconds,
        ...(challenge.devPreviewCode ? { devPreviewCode: challenge.devPreviewCode } : {}),
      };
    }

    return this.buildAdminSession(admin);
  }

  async sendAdminOtp(dto: OtpSendDto) {
    const identifier = this.otpService.normalizeAndValidateIdentifier(
      dto.channel,
      dto.identifier,
    );
    const admin =
      dto.channel === 'email'
        ? await this.prisma.adminUser.findUnique({ where: { email: identifier }, select: { id: true, status: true } })
        : await this.prisma.adminUser.findFirst({ where: { phone: identifier }, select: { id: true, status: true } });

    return this.otpService.sendChallenge({
      actorType: 'ADMIN',
      channel: dto.channel,
      identifier,
      adminUserId: admin && admin.status === 'ACTIVE' ? admin.id : null,
    });
  }

  async verifyAdminOtp(dto: OtpVerifyDto) {
    const challenge = await this.otpService.verifyChallenge({
      actorType: 'ADMIN',
      channel: dto.channel,
      identifier: dto.identifier,
      challengeId: dto.challengeId,
      code: dto.code,
    });

    if (!challenge.adminUserId) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const admin = await this.prisma.adminUser.findUnique({
      where: { id: challenge.adminUserId },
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
      throw new UnauthorizedException('Admin account inactive');
    }

    return this.buildAdminSession(admin);
  }

  private async buildAdminSession(admin: {
    id: string;
    email: string;
    fullName: string;
    roleAssignments: Array<{
      role: {
        slug: string;
        permissions: Array<{ permission: { key: string } }>;
      };
    }>;
  }) {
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
      requiresOtp: false as const,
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

  async rotateCustomerRefreshToken(rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || !stored.customerId || stored.revokedAt || stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Atomic single-use revocation to prevent concurrent replay
    const revoked = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) {
      throw new UnauthorizedException('Refresh token already rotated');
    }

    const customer = await this.prisma.customer.findUnique({
      where: { id: stored.customerId },
      select: CUSTOMER_PUBLIC_SELECT,
    });
    if (!customer || customer.status !== 'ACTIVE') {
      throw new UnauthorizedException('Customer account inactive');
    }

    const tokens = await this.issueTokens(
      {
        sub: customer.id,
        actorType: 'CUSTOMER',
        email: customer.email,
        roles: ['customer'],
        permissions: [],
      },
      { customerId: customer.id },
    );

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      customer: formatCustomerProfile(customer),
    };
  }

  async rotateRefreshToken(rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.revokedAt || stored.expiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const revoked = await this.prisma.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count !== 1) {
      throw new UnauthorizedException('Refresh token already rotated');
    }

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

    const ttlMs = owner.customerId ? CUSTOMER_REFRESH_TTL_MS : ADMIN_REFRESH_TTL_MS;
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        tokenHash: hashToken(refreshToken),
        adminUserId: owner.adminUserId ?? null,
        customerId: owner.customerId ?? null,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });

    return { accessToken, refreshToken };
  }
}
