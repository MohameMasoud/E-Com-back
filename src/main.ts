import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import * as path from 'path';
import { AppModule } from './app.module';
import { GlobalHttpExceptionFilter } from './common/filters/http-exception.filter';
import type { AppEnv } from './config/env.validation';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true, // Required in Phase 4 for payment webhook signature verification
  });

  const config = app.get<ConfigService<AppEnv, true>>(ConfigService);
  const port = config.get('APP_PORT', { infer: true });
  const env = config.get('APP_ENV', { infer: true });
  const frontendUrl = config.get('FRONTEND_URL', { infer: true });
  const dashboardUrl = config.get('DASHBOARD_URL', { infer: true });

  const allowedOrigins = Array.from(
    new Set(
      [
        frontendUrl,
        dashboardUrl,
        ...(env !== 'production' ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : []),
      ]
        .flatMap((value) => value.split(','))
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  );

  app.use(helmet());
  app.use(cookieParser());
  app.useStaticAssets(path.resolve(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
    dotfiles: 'deny',
    setHeaders: (res: Response, filePath: string) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (filePath.toLowerCase().endsWith('.pdf')) {
        res.setHeader('Content-Disposition', 'attachment');
      }
    },
  });
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new GlobalHttpExceptionFilter());

  if (env !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Saudi Single-Store E-Commerce API')
      .setDescription('Official OpenAPI contract for storefront/ and dashboard/ clients.')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  const expressApp = app.getHttpAdapter().getInstance() as {
    get: (path: string, handler: (_req: unknown, res: Response) => void) => void;
  };
  expressApp.get('/', (_req: unknown, res: Response) => {
    res.json({
      success: true,
      service: 'Saudi Single-Store E-Commerce API',
      health: '/api/v1/health',
      docs: env !== 'production' ? '/api/docs' : undefined,
      apiPrefix: '/api/v1',
    });
  });

  app.enableShutdownHooks();
  const listenPort = Number(process.env.PORT) || port || 3000;
  await app.listen(listenPort, '0.0.0.0');
}

void bootstrap();
