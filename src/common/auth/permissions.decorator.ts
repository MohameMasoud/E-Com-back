import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'required_permissions';
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export const ACTOR_TYPE_KEY = 'required_actor_type';
export const RequireActor = (actorType: 'ADMIN' | 'CUSTOMER') =>
  SetMetadata(ACTOR_TYPE_KEY, actorType);
