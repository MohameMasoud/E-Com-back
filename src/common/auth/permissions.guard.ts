import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ACTOR_TYPE_KEY, PERMISSIONS_KEY } from './permissions.decorator';
import type { AuthenticatedRequest } from './jwt-auth.guard';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredActor = this.reflector.getAllAndOverride<'ADMIN' | 'CUSTOMER' | undefined>(
      ACTOR_TYPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const requiredPermissions =
      this.reflector.getAllAndOverride<string[] | undefined>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = req.user;
    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    if (requiredActor && user.actorType !== requiredActor) {
      throw new ForbiddenException('Access denied for this account type');
    }

    if (requiredPermissions.length > 0) {
      if (user.actorType !== 'ADMIN') {
        throw new ForbiddenException('Admin permission required');
      }
      const hasAll = requiredPermissions.every((perm) => user.permissions.includes(perm));
      if (!hasAll) {
        throw new ForbiddenException('Insufficient permissions');
      }
    }

    return true;
  }
}
