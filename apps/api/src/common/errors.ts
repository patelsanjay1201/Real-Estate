import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  PreconditionFailedException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const notFound = (what = 'Resource') => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found` });
export const forbidden = (message = 'Not permitted') => new ForbiddenException({ code: 'FORBIDDEN', message });
export const conflict = (code: string, message: string) => new ConflictException({ code, message });
export const businessRule = (code: string, message: string, extra?: { errors?: unknown[] }) =>
  new UnprocessableEntityException({ code, message, ...extra });
export const staleVersion = () =>
  new PreconditionFailedException({ code: 'STALE_VERSION', message: 'The record changed since you read it' });
