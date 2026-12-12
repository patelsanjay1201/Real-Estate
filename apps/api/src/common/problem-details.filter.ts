import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@reos/db';
import type { Request, Response } from 'express';

interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: unknown[];
  requestId?: string;
  [extra: string]: unknown;
}

const BASE = 'https://docs.reos.dev/errors/';

/** Every error leaves the API as RFC 9457 problem details. Internal details never leak. */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request & { id?: string }>();
    const problem = this.toProblem(exception);
    problem.requestId = String(req.id ?? '');
    if (problem.status >= 500) this.logger.error(exception);
    res.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(e: unknown): Problem {
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const body = e.getResponse() as string | { message?: string | string[]; code?: string; error?: string; errors?: unknown[] };
      const obj = typeof body === 'string' ? { message: body } : body;
      const code = obj.code ?? defaultCode(status);
      if (Array.isArray(obj.message)) {
        return { type: BASE + 'validation', title: 'Validation failed', status, code: 'VALIDATION_FAILED', errors: obj.message };
      }
      // Extra members a domain error carries (row errors, the id of a conflicting record).
      const { message: _m, code: _c, error: _e, statusCode: _s, ...extra } = obj as Record<string, unknown>;
      void [_m, _c, _e, _s];
      return {
        ...extra,
        type: BASE + code.toLowerCase(),
        title: obj.error ?? HttpStatus[status] ?? 'Error',
        status,
        code,
        detail: obj.message,
      };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002')
        return {
          type: BASE + 'conflict',
          title: 'Conflict',
          status: 409,
          code: 'UNIQUE_VIOLATION',
          detail: 'A record with these values already exists',
        };
      if (e.code === 'P2025') return { type: BASE + 'not_found', title: 'Not Found', status: 404, code: 'NOT_FOUND' };
      if (e.code === 'P2003')
        return {
          type: BASE + 'invalid_reference',
          title: 'Unprocessable',
          status: 422,
          code: 'INVALID_REFERENCE',
          detail: 'A referenced record does not exist',
        };
    }
    return { type: BASE + 'internal', title: 'Internal Server Error', status: 500, code: 'INTERNAL' };
  }
}

function defaultCode(status: number): string {
  return HttpStatus[status] ?? 'ERROR';
}
