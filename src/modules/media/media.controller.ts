import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { mkdir, writeFile } from 'fs/promises';
import { memoryStorage } from 'multer';
import * as path from 'path';
import { PrismaService } from '../../database/prisma.service';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PermissionsGuard } from '../../common/auth/permissions.guard';
import { RequirePermissions } from '../../common/auth/permissions.decorator';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function matchesImageMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

@ApiTags('Media')
@Controller('media')
export class MediaController {
  private readonly uploadsDir = path.resolve(process.cwd(), 'uploads');

  constructor(private readonly prisma: PrismaService) {}

  @Post('upload')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermissions('products.write')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOperation({ summary: 'Upload product image (JPEG/PNG/WebP/GIF, max 5MB)' })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_UPLOAD_BYTES },
    }),
  )
  async uploadImage(@UploadedFile() file?: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new BadRequestException('Image file is required under field "file"');
    }

    const ext = ALLOWED_IMAGE_TYPES[file.mimetype];
    if (!ext || !matchesImageMagicBytes(file.buffer, file.mimetype)) {
      throw new BadRequestException('Only valid JPEG, PNG, WebP, or GIF image files are allowed');
    }

    await mkdir(this.uploadsDir, { recursive: true });

    const filename = `${randomUUID()}.${ext}`;
    const targetPath = path.resolve(this.uploadsDir, filename);
    if (!targetPath.startsWith(this.uploadsDir + path.sep)) {
      throw new BadRequestException('Invalid upload destination');
    }

    await writeFile(targetPath, file.buffer);
    const publicUrl = `/uploads/${filename}`;

    const asset = await this.prisma.mediaAsset.create({
      data: {
        storageProvider: 'local',
        storageKey: filename,
        publicUrl,
        mimeType: file.mimetype,
        sizeBytes: file.size,
      },
      select: { id: true, publicUrl: true, mimeType: true, sizeBytes: true },
    });

    return {
      success: true,
      data: asset,
    };
  }
}
