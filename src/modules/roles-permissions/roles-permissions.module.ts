import { Module } from '@nestjs/common';
import { RolesPermissionsController } from './roles-permissions.controller';

@Module({
  controllers: [RolesPermissionsController],
})
export class RolesPermissionsModule {}
