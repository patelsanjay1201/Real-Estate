import { plainToInstance, Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, MinLength, ValidateIf, validateSync } from 'class-validator';

export enum NodeEnv {
  development = 'development',
  test = 'test',
  production = 'production',
}

/** Environment contract. The app refuses to start when this does not validate. */
export class Env {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.development;

  @Type(() => Number)
  @IsInt()
  PORT = 4000;

  /** Runtime role (reos_app): RLS applies. Never the migration owner. */
  @IsString()
  APP_DATABASE_URL!: string;

  @IsString()
  REDIS_URL = 'redis://localhost:6379';

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET!: string;

  @Type(() => Number)
  @IsInt()
  JWT_ACCESS_TTL_SECONDS = 900;

  @Type(() => Number)
  @IsInt()
  REFRESH_TTL_DAYS = 14;

  @IsString()
  @IsOptional()
  WEB_ORIGIN = 'http://localhost:3000';

  @Type(() => Number)
  @IsInt()
  LOGIN_MAX_FAILURES = 5;

  /** Longest a salesperson may hold a unit before it returns to inventory. */
  @Type(() => Number)
  @IsInt()
  HOLD_MAX_HOURS = 48;

  /** Region for phone numbers typed without a country code (ISO 3166 alpha-2). */
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  DEFAULT_PHONE_REGION = 'IN';

  /** log | smtp. Every third-party capability is chosen by a *_PROVIDER variable. */
  @IsIn(['log', 'smtp'])
  EMAIL_PROVIDER = 'log';

  /** e.g. smtp://localhost:1025 (Mailpit) or smtps://user:pass@smtp-relay.brevo.com:465 */
  @ValidateIf((e: Env) => e.EMAIL_PROVIDER === 'smtp')
  @IsString()
  SMTP_URL?: string;

  @ValidateIf((e: Env) => e.EMAIL_PROVIDER === 'smtp')
  @IsString()
  EMAIL_FROM?: string;

  /** none | turnstile. Bot check for public website forms; Cloudflare Turnstile is free. */
  @IsIn(['none', 'turnstile'])
  CAPTCHA_PROVIDER = 'none';

  @ValidateIf((e: Env) => e.CAPTCHA_PROVIDER === 'turnstile')
  @IsString()
  TURNSTILE_SECRET_KEY?: string;

  /** Most submissions one lead source accepts per minute, across all senders. */
  @Type(() => Number)
  @IsInt()
  INTAKE_RATE_PER_MINUTE = 60;

  /** A captured lead with an owner gets a first-call task due this many minutes after it arrives. */
  @Type(() => Number)
  @IsInt()
  INTAKE_FIRST_CALL_MINUTES = 30;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const env = plainToInstance(Env, raw, { enableImplicitConversion: true });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length) {
    const msg = errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`).join('; ');
    throw new Error(`Invalid environment: ${msg}`);
  }
  return env;
}
