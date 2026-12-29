import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AppEnv } from '../../config/env.validation';
import type { AuthPrincipal } from './auth-principal.interface';
import type { AuthenticatedRequest } from './jwt-auth.guard';

@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return true;
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return true;
    }

    try {
      const payload = await this.jwtService.verifyAsync<AuthPrincipal>(token, {
        secret: this.config.get('JWT_SECRET', { infer: true }),
      });
      req.user = payload;
    } catch {
      // Ignore invalid/expired token on optional-auth public routes; req.user remains undefined
    }

    return true;
  }
}
