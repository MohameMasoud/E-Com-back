import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { GlobalHttpExceptionFilter } from './common/filters/http-exception.filter';
import type { AppEnv } from './config/env.validation';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    rawBody: true, // Required in Phase 4 for payment webhook signature verification
  });

  const config = app.get<ConfigService<AppEnv, true>>(ConfigService);
  const port = config.get('APP_PORT', { infer: true });
  const env = config.get('APP_ENV', { infer: true });
  const frontendUrl = config.get('FRONTEND_URL', { infer: true });
  const dashboardUrl = config.get('DASHBOARD_URL', { infer: true });

  app.use(helmet());
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: [frontendUrl, dashboardUrl],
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

  const httpAdapter = app.getHttpAdapter();
  httpAdapter.get('/', (_req: unknown, res: { json: (body: unknown) => void }) => {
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
