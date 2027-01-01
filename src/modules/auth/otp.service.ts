import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import type { AppEnv } from '../../config/env.validation';
import { PrismaService } from '../../database/prisma.service';
import { OTP_CODE_REGEX, SAUDI_PHONE_REGEX } from '../../common/validators/saudi.validators';

export type OtpChannel = 'sms' | 'email';
export type OtpActorType = 'CUSTOMER' | 'ADMIN';

export const OTP_TTL_SECONDS = 300; // 5 minutes
export const OTP_RESEND_COOLDOWN_SECONDS = 60; // 60 seconds
export const OTP_MAX_ATTEMPTS = 5;

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface OtpChallengeResponse {
  challengeId: string;
  channel: OtpChannel;
  maskedDestination: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  devPreviewCode?: string;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  normalizeAndValidateIdentifier(channel: OtpChannel, rawIdentifier: string): string {
    const trimmed = rawIdentifier.trim();
    if (channel === 'sms') {
      if (!SAUDI_PHONE_REGEX.test(trimmed)) {
        throw new BadRequestException(
          'رقم الجوال السعودي يجب أن يبدأ بـ 05 ويتكون من 10 أرقام (05XXXXXXXX)',
        );
      }
      return trimmed;
    }

    const email = trimmed.toLowerCase();
    if (!SIMPLE_EMAIL_REGEX.test(email)) {
      throw new BadRequestException('البريد الإلكتروني غير صالح');
    }
    return email;
  }

  maskDestination(channel: OtpChannel, identifier: string): string {
    if (channel === 'sms') {
      if (identifier.length < 4) return '******';
      return `${identifier.slice(0, 2)}${'*'.repeat(Math.max(4, identifier.length - 4))}${identifier.slice(-2)}`;
    }
    const [local = '', domain = ''] = identifier.split('@');
    const visible = local.slice(0, Math.min(2, local.length));
    return `${visible}***@${domain}`;
  }

  private getPepper(): string {
    const pepper = this.config.get('OTP_PEPPER', { infer: true })?.trim();
    if (pepper) return pepper;
    return this.config.get('JWT_SECRET', { infer: true });
  }

  hashCode(challengeId: string, code: string): string {
    return createHmac('sha256', this.getPepper())
      .update(`${challengeId}:${code}`)
      .digest('hex');
  }

  private safeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  private async dispatchCode(
    channel: OtpChannel,
    identifier: string,
    code: string,
    challengeId: string,
  ): Promise<boolean> {
    const webhookUrl =
      channel === 'sms'
        ? this.config.get('OTP_SMS_WEBHOOK_URL', { infer: true })?.trim()
        : this.config.get('OTP_EMAIL_WEBHOOK_URL', { infer: true })?.trim();

    if (!webhookUrl) {
      if (this.config.get('APP_ENV', { infer: true }) !== 'production') {
        this.logger.log(
          `[DEV OTP] challenge=${challengeId} channel=${channel} to=${this.maskDestination(channel, identifier)} code=${code} (no outbound webhook configured)`,
        );
      }
      return false;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel,
          to: identifier,
          code,
          challengeId,
          expiresInSeconds: OTP_TTL_SECONDS,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        this.logger.warn(`OTP webhook delivery returned HTTP ${response.status} for challenge ${challengeId}`);
        return false;
      }
      return true;
    } catch {
      this.logger.warn(`OTP webhook delivery failed for challenge ${challengeId}`);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async sendChallenge(params: {
    actorType: OtpActorType;
    channel: OtpChannel;
    identifier: string;
    customerId?: string | null;
    adminUserId?: string | null;
  }): Promise<OtpChallengeResponse> {
    const normalizedIdentifier = this.normalizeAndValidateIdentifier(
      params.channel,
      params.identifier,
    );
    const now = new Date();

    // Enforce 60-second resend cooldown per (actorType, channel, identifier)
    const latest = await this.prisma.otpChallenge.findFirst({
      where: {
        actorType: params.actorType,
        channel: params.channel,
        identifier: normalizedIdentifier,
        resendAvailableAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
      select: { resendAvailableAt: true },
    });

    if (latest) {
      const retryAfter = Math.max(
        1,
        Math.ceil((latest.resendAvailableAt.getTime() - now.getTime()) / 1000),
      );
      throw new HttpException(
        {
          message: `يرجى الانتظار ${retryAfter} ثانية قبل إعادة إرسال رمز التحقق`,
          resendAfterSeconds: retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const challengeId = randomUUID();
    const code = randomInt(100000, 1000000).toString();
    const codeHash = this.hashCode(challengeId, code);
    const expiresAt = new Date(now.getTime() + OTP_TTL_SECONDS * 1000);
    const resendAvailableAt = new Date(now.getTime() + OTP_RESEND_COOLDOWN_SECONDS * 1000);

    await this.prisma.otpChallenge.create({
      data: {
        id: challengeId,
        actorType: params.actorType,
        channel: params.channel,
        identifier: normalizedIdentifier,
        customerId: params.customerId ?? null,
        adminUserId: params.adminUserId ?? null,
        codeHash,
        attempts: 0,
        maxAttempts: OTP_MAX_ATTEMPTS,
        expiresAt,
        resendAvailableAt,
        createdAt: now,
      },
    });

    const deliveredViaWebhook = await this.dispatchCode(
      params.channel,
      normalizedIdentifier,
      code,
      challengeId,
    );
    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';

    return {
      challengeId,
      channel: params.channel,
      maskedDestination: this.maskDestination(params.channel, normalizedIdentifier),
      expiresInSeconds: OTP_TTL_SECONDS,
      resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      ...(!isProd && !deliveredViaWebhook ? { devPreviewCode: code } : {}),
    };
  }

  async verifyChallenge(params: {
    actorType: OtpActorType;
    channel: OtpChannel;
    identifier: string;
    challengeId: string;
    code: string;
  }) {
    const normalizedIdentifier = this.normalizeAndValidateIdentifier(
      params.channel,
      params.identifier,
    );
    const normalizedCode = params.code.trim();
    if (!OTP_CODE_REGEX.test(normalizedCode)) {
      throw new BadRequestException('رمز التحقق OTP يجب أن يتكون من 6 أرقام');
    }

    const challenge = await this.prisma.otpChallenge.findUnique({
      where: { id: params.challengeId },
    });

    if (
      !challenge ||
      challenge.actorType !== params.actorType ||
      challenge.channel !== params.channel ||
      challenge.identifier !== normalizedIdentifier
    ) {
      throw new UnauthorizedException('رمز التحقق غير صالح أو غير مطابق');
    }

    if (challenge.consumedAt) {
      throw new UnauthorizedException('تم استخدام رمز التحقق مسبقاً');
    }

    const now = new Date();
    if (challenge.expiresAt <= now) {
      throw new UnauthorizedException('انتهت صلاحية رمز التحقق، يرجى طلب رمز جديد');
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      throw new UnauthorizedException('تم تجاوز الحد الأقصى لمحاولات التحقق');
    }

    const candidateHash = this.hashCode(challenge.id, normalizedCode);
    if (!this.safeEqualHex(candidateHash, challenge.codeHash)) {
      const nextAttempts = challenge.attempts + 1;
      await this.prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      const remaining = Math.max(0, challenge.maxAttempts - nextAttempts);
      throw new UnauthorizedException(
        remaining > 0
          ? `رمز التحقق غير صحيح (المتبقي ${remaining} محاولات)`
          : 'رمز التحقق غير صحيح وتم تجاوز الحد الأقصى للمحاولات',
      );
    }

    // Atomic single-use consumption to prevent replay races
    const consumed = await this.prisma.otpChallenge.updateMany({
      where: {
        id: challenge.id,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: challenge.maxAttempts },
      },
      data: { consumedAt: now },
    });

    if (consumed.count !== 1) {
      throw new UnauthorizedException('تم استخدام رمز التحقق مسبقاً أو انتهت صلاحيته');
    }

    return challenge;
  }
}
