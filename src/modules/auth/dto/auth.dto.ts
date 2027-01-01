import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString, IsUUID, MinLength } from 'class-validator';
import { IsOtpCode, IsSaudiPhone, IsStrongPassword } from '../../../common/validators/saudi.validators';

export class RegisterCustomerDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty({ description: 'At least 8 characters with letters and numbers' })
  @IsString()
  @IsStrongPassword()
  password!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  firstName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  lastName?: string;

  @ApiPropertyOptional({ example: 'أحمد العتيبي' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  fullName?: string;

  @ApiPropertyOptional({ example: '0501234567' })
  @IsOptional()
  @IsString()
  @IsSaudiPhone()
  phone?: string;

  @ApiPropertyOptional({ example: 'الرياض' })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({ example: 'طريق الملك فهد' })
  @IsOptional()
  @IsString()
  address?: string;
}

export class LoginDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  password!: string;
}

export class RefreshTokenDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class OtpSendDto {
  @ApiProperty({ enum: ['sms', 'email'] })
  @IsIn(['sms', 'email'])
  channel!: 'sms' | 'email';

  @ApiProperty({ example: '0501234567' })
  @IsString()
  @MinLength(3)
  identifier!: string;
}

export class OtpVerifyDto {
  @ApiProperty({ enum: ['sms', 'email'] })
  @IsIn(['sms', 'email'])
  channel!: 'sms' | 'email';

  @ApiProperty({ example: '0501234567' })
  @IsString()
  @MinLength(3)
  identifier!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  challengeId!: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @IsOtpCode()
  code!: string;
}
