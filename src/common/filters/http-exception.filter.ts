import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorBody {
  success: false;
  statusCode: number;
  message: string | string[];
  path: string;
  timestamp: string;
}

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalHttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null && 'message' in res) {
        const extracted = (res as { message?: string | string[] }).message;
        if (extracted) {
          message = extracted;
        }
      }
    } else if (exception instanceof Error) {
      const errorCode =
        'code' in exception && typeof (exception as { code?: unknown }).code === 'string'
          ? (exception as { code: string }).code
          : undefined;

      if (
        exception.name === 'PrismaClientInitializationError' ||
        errorCode === 'P1001' ||
        errorCode === 'P1002' ||
        errorCode === 'P1003'
      ) {
        statusCode = HttpStatus.SERVICE_UNAVAILABLE;
        message = 'Service temporarily unavailable (database offline)';
        this.logger.warn(`Database offline on ${request.method} ${request.url}: ${exception.message}`);
      } else {
        // Log safe error summary without exposing stack traces or sensitive payloads to clients
        this.logger.error(`Unhandled exception on ${request.method} ${request.url}: ${exception.message}`);
      }
    }

    const body: ErrorBody = {
      success: false,
      statusCode,
      message,
      path: request.url,
      timestamp: new Date().toISOString(),
    };

    response.status(statusCode).json(body);
  }
}
