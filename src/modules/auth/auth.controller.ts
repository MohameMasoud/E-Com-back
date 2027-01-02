import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { AppEnv } from '../../config/env.validation';
import { AuthService } from './auth.service';
import {
  LoginDto,
  OtpSendDto,
  OtpVerifyDto,
  RefreshTokenDto,
  RegisterCustomerDto,
} from './dto/auth.dto';

const CUSTOMER_REFRESH_COOKIE = 'customer_refresh_token';
const ADMIN_REFRESH_COOKIE = 'admin_refresh_token';
const CUSTOMER_REFRESH_MAX_AGE_SECONDS = 90 * 24 * 60 * 60; // 90 days
const ADMIN_REFRESH_MAX_AGE_SECONDS = 14 * 24 * 60 * 60; // 14 days

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  private setRefreshCookie(
    res: Response,
    name: string,
    token: string,
    maxAgeSeconds: number,
  ): void {
    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';
    const parts = [
      `${name}=${encodeURIComponent(token)}`,
      `Max-Age=${maxAgeSeconds}`,
      'Path=/api/v1/auth',
      'HttpOnly',
      ...(isProd ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
    ];
    res.append('Set-Cookie', parts.join('; '));
  }

  private clearRefreshCookie(res: Response, name: string): void {
    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';
    const parts = [
      `${name}=`,
      'Max-Age=0',
      'Path=/api/v1/auth',
      'HttpOnly',
      ...(isProd ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
    ];
    res.append('Set-Cookie', parts.join('; '));
  }

  private setCustomerRefreshCookie(res: Response, token: string): void {
    this.setRefreshCookie(res, CUSTOMER_REFRESH_COOKIE, token, CUSTOMER_REFRESH_MAX_AGE_SECONDS);
    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';
    res.append(
      'Set-Cookie',
      [
        'customer_session_hint=1',
        `Max-Age=${CUSTOMER_REFRESH_MAX_AGE_SECONDS}`,
        'Path=/',
        ...(isProd ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
      ].join('; '),
    );
  }

  private clearCustomerRefreshCookie(res: Response): void {
    this.clearRefreshCookie(res, CUSTOMER_REFRESH_COOKIE);
    const isProd = this.config.get('APP_ENV', { infer: true }) === 'production';
    res.append(
      'Set-Cookie',
      [
        'customer_session_hint=',
        'Max-Age=0',
        'Path=/',
        ...(isProd ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
      ].join('; '),
    );
  }

  private setAdminRefreshCookie(res: Response, token: string): void {
    this.setRefreshCookie(res, ADMIN_REFRESH_COOKIE, token, ADMIN_REFRESH_MAX_AGE_SECONDS);
  }

  private clearAdminRefreshCookie(res: Response): void {
    this.clearRefreshCookie(res, ADMIN_REFRESH_COOKIE);
  }

  @Post('customer/register')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Register a new customer account' })
  async registerCustomer(
    @Body() dto: RegisterCustomerDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.registerCustomer(dto);
    this.setCustomerRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: { user: result.user, customer: result.customer, accessToken: result.accessToken },
    };
  }

  @Post('customer/login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Authenticate a customer' })
  async loginCustomer(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.loginCustomer(dto);
    this.setCustomerRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: { user: result.user, customer: result.customer, accessToken: result.accessToken },
    };
  }

  @Post('customer/otp/send')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Send 6-digit OTP challenge to customer via sms or email' })
  async sendCustomerOtp(@Body() dto: OtpSendDto) {
    const data = await this.authService.sendCustomerOtp(dto);
    return { success: true, data };
  }

  @Post('customer/otp/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Verify customer OTP challenge, return accessToken + customer, and set 90-day refresh cookie',
  })
  async verifyCustomerOtp(
    @Body() dto: OtpVerifyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyCustomerOtp(dto);
    this.setCustomerRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: {
        accessToken: result.accessToken,
        customer: result.customer,
      },
    };
  }

  @Post('customer/refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Rotate long-lived customer HttpOnly refresh cookie and return new accessToken + customer',
  })
  async refreshCustomer(
    @Req() req: Request,
    @Body() dto: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const rawToken = cookies[CUSTOMER_REFRESH_COOKIE] ?? dto.refreshToken;
    if (!rawToken) {
      throw new UnauthorizedException('Refresh token not provided');
    }
    const result = await this.authService.rotateCustomerRefreshToken(rawToken);
    this.setCustomerRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: {
        accessToken: result.accessToken,
        customer: result.customer,
      },
    };
  }

  @Post('admin/login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Authenticate an administrator (supports optional 2FA OTP challenge)' })
  async loginAdmin(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.loginAdmin(dto);
    if (result.requiresOtp) {
      return {
        success: true,
        data: {
          requiresOtp: true,
          challengeId: result.challengeId,
          channel: result.channel,
          maskedDestination: result.maskedDestination,
          resendAfterSeconds: result.resendAfterSeconds,
          ...(result.devPreviewCode ? { devPreviewCode: result.devPreviewCode } : {}),
        },
      };
    }

    this.setAdminRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: { admin: result.admin, accessToken: result.accessToken },
    };
  }

  @Post('admin/otp/send')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Send 6-digit OTP challenge to admin via sms or email' })
  async sendAdminOtp(@Body() dto: OtpSendDto) {
    const data = await this.authService.sendAdminOtp(dto);
    return { success: true, data };
  }

  @Post('admin/otp/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Verify admin OTP challenge and return accessToken + admin' })
  async verifyAdminOtp(
    @Body() dto: OtpVerifyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyAdminOtp(dto);
    this.setAdminRefreshCookie(res, result.refreshToken);
    return {
      success: true,
      data: {
        accessToken: result.accessToken,
        admin: result.admin,
      },
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token and obtain new access token' })
  async refresh(
    @Req() req: Request,
    @Body() dto: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const rawToken = cookies[ADMIN_REFRESH_COOKIE] ?? dto.refreshToken;
    if (!rawToken) {
      throw new UnauthorizedException('Refresh token not provided');
    }
    const tokens = await this.authService.rotateRefreshToken(rawToken);
    this.setAdminRefreshCookie(res, tokens.refreshToken);
    return { success: true, data: { accessToken: tokens.accessToken } };
  }

  @Post('customer/logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke customer refresh token and clear partitioned session cookie' })
  async logoutCustomer(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const rawToken = cookies[CUSTOMER_REFRESH_COOKIE];
    if (rawToken) {
      await this.authService.revokeRefreshToken(rawToken);
    }
    this.clearCustomerRefreshCookie(res);
    return { success: true };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke admin refresh token and clear admin session cookie' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const rawToken = cookies[ADMIN_REFRESH_COOKIE];
    if (rawToken) {
      await this.authService.revokeRefreshToken(rawToken);
    }
    this.clearAdminRefreshCookie(res);
    return { success: true };
  }
}
