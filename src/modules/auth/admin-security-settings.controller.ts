import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';
import { JwtAuthGuard, type AuthenticatedRequest } from '../../common/auth/jwt-auth.guard';
import { RequireActor } from '../../common/auth/permissions.decorator';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { IsSaudiPhone } from '../../common/validators/saudi.validators';
import { AuthService } from './auth.service';

class UpdateAdminSecuritySettingsDto {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  twoFactorEnabled?: boolean;

  @ApiPropertyOptional({ enum: ['email', 'sms'], example: 'email' })
  @IsOptional()
  @IsIn(['email', 'sms'])
  defaultChannel?: 'email' | 'sms';

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  otpRequiredOnEveryLogin?: boolean;

  @ApiPropertyOptional({ example: '0501234567' })
  @IsOptional()
  @IsString()
  @IsSaudiPhone()
  adminPhone?: string;
}

@ApiTags('Admin Security Settings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireActor('ADMIN')
@Controller('admin/settings')
export class AdminSecuritySettingsController {
  constructor(private readonly authService: AuthService) {}

  @Get('security')
  @ApiOperation({ summary: 'Get dashboard 2FA and OTP security settings' })
  async getSecuritySettings(@Req() req: AuthenticatedRequest) {
    const data = await this.authService.getAdminSecuritySettings(req.user!.sub);
    return { success: true, data };
  }

  @Put('security')
  @ApiOperation({ summary: 'Update dashboard 2FA and OTP security settings' })
  async updateSecuritySettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateAdminSecuritySettingsDto,
  ) {
    const data = await this.authService.updateAdminSecuritySettings(req.user!.sub, {
      twoFactorEnabled: dto.twoFactorEnabled,
      defaultChannel: dto.defaultChannel,
      otpRequiredOnEveryLogin: dto.otpRequiredOnEveryLogin,
      adminPhone: dto.adminPhone,
    });
    return { success: true, data };
  }
}
