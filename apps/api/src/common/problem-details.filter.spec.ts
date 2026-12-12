import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@reos/db';
import { ProblemDetailsFilter } from './problem-details.filter';

function run(exception: unknown) {
  const out: { status?: number; body?: Record<string, unknown> } = {};
  const res = {
    status(s: number) {
      out.status = s;
      return this;
    },
    type() {
      return this;
    },
    json(b: Record<string, unknown>) {
      out.body = b;
      return this;
    },
  };
  const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ id: 'req-1' }) }) };
  new ProblemDetailsFilter().catch(exception, host as never);
  return out;
}

describe('ProblemDetailsFilter', () => {
  it('maps validation errors to a 400 with the field messages', () => {
    const out = run(new BadRequestException(['email must be an email']));
    expect(out.status).toBe(400);
    expect(out.body).toMatchObject({ code: 'VALIDATION_FAILED', errors: ['email must be an email'], requestId: 'req-1' });
  });
  it('keeps a domain error code', () => {
    const out = run(new ConflictException({ code: 'ALREADY_MEMBER', message: 'x' }));
    expect(out.body).toMatchObject({ status: 409, code: 'ALREADY_MEMBER', detail: 'x' });
  });
  it('maps unique violations to 409 without leaking the constraint', () => {
    const out = run(new Prisma.PrismaClientKnownRequestError('dup on users_email_key', { code: 'P2002', clientVersion: 'x' }));
    expect(out.status).toBe(409);
    expect(JSON.stringify(out.body)).not.toContain('users_email_key');
  });
  it('hides unknown errors behind a 500', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const out = run(new Error('db password is hunter2'));
    expect(out.status).toBe(500);
    expect(JSON.stringify(out.body)).not.toContain('hunter2');
  });
});
