import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PreconditionFailedException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const notFound = (what = 'Resource') => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found` });
export const forbidden = (message = 'Not permitted') => new ForbiddenException({ code: 'FORBIDDEN', message });
/** extra: additional problem members, e.g. { leadId } so the client can open the existing record. */
export const conflict = (code: string, message: string, extra?: Record<string, unknown>) =>
  new ConflictException({ code, message, ...extra });
export const businessRule = (code: string, message: string, extra?: { errors?: unknown[] }) =>
  new UnprocessableEntityException({ code, message, ...extra });
export const staleVersion = () =>
  new PreconditionFailedException({ code: 'STALE_VERSION', message: 'The record changed since you read it' });
