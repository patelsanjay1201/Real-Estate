import { plainToInstance, Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, Min, MinLength, ValidateIf, validateSync } from 'class-validator';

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

  /**
   * none | imap. Where lead-alert emails are collected from: one mailbox for the whole platform.
   * Each email source has its own address, INBOUND_EMAIL_ADDRESS with +<source key> before the @.
   */
  @IsIn(['none', 'imap'])
  INBOUND_EMAIL_PROVIDER = 'none';

  /** The mailbox's address, e.g. leads@example.com (Gmail and most providers deliver leads+anything@ to it). */
  @ValidateIf((e: Env) => e.INBOUND_EMAIL_PROVIDER !== 'none')
  @Matches(/^[^\s@+]+@[^\s@]+\.[^\s@]+$/, { message: 'INBOUND_EMAIL_ADDRESS must be a plain address without +' })
  INBOUND_EMAIL_ADDRESS?: string;

  /** e.g. imaps://leads%40example.com:app-password@imap.gmail.com:993 */
  @ValidateIf((e: Env) => e.INBOUND_EMAIL_PROVIDER === 'imap')
  @Matches(/^imaps?:\/\//, { message: 'IMAP_URL must start with imap:// or imaps://' })
  IMAP_URL?: string;

  /** Folder to read alerts from. */
  @IsString()
  IMAP_MAILBOX = 'INBOX';

  /**
   * none | graph. Meta (Facebook and Instagram) lead ads: graph receives Meta's leadgen webhook and
   * reads each lead from the Graph API with the Page's token. Needs a Meta app (free).
   */
  @IsIn(['none', 'graph'])
  META_LEADS_PROVIDER = 'none';

  /**
   * none | cloud. WhatsApp Business Platform (Cloud API): cloud receives messages through Meta's
   * webhook and sends replies with each number's token. Uses the same Meta app as lead ads.
   */
  @IsIn(['none', 'cloud'])
  WHATSAPP_PROVIDER = 'none';

  /**
   * none | elevenlabs. AI voice agent: elevenlabs receives ElevenLabs Agents post-call webhooks and
   * records each call. Each organization's agent id and webhook secret are saved on its lead source.
   */
  @IsIn(['none', 'elevenlabs'])
  VOICE_PROVIDER = 'none';

  /**
   * none | graph. Scheduled Facebook and Instagram posts (ADR 0035): graph connects Pages through
   * Facebook Login and publishes with each Page's token. Needs META_APP_ID, META_APP_SECRET and
   * PUBLIC_API_URL (a public https address Meta can fetch images from). simulator (ADR 0036) runs the
   * whole flow against a built-in stand-in for Meta, with test accounts marked simulated; nothing reaches
   * Facebook or Instagram. Refused when NODE_ENV=production.
   */
  @IsIn(['none', 'graph', 'simulator'])
  SOCIAL_PROVIDER = 'none';

  /** The Meta app's App ID, for Facebook Login. */
  @ValidateIf((e: Env) => e.SOCIAL_PROVIDER === 'graph')
  @Matches(/^\d{5,30}$/, { message: 'META_APP_ID is the numeric App ID from the Meta app dashboard' })
  META_APP_ID?: string;

  /**
   * The API's public https address (for example https://api.example.com or a tunnel while testing).
   * Meta fetches post images from signed links under it. Without it posts cannot be published.
   */
  @IsOptional()
  @Matches(/^https?:\/\/[^\s/]+(\/[^\s]*)?$/, { message: 'PUBLIC_API_URL must be an http(s) address without spaces' })
  PUBLIC_API_URL?: string;

  /** Largest image upload for the media library, in megabytes. */
  @Type(() => Number)
  @IsInt()
  MEDIA_MAX_MB = 20;

  /**
   * none | ollama | anthropic. The language model for AI suggestions and the assistant. ollama runs
   * locally and is free; lead details never leave your server with it. anthropic is the hosted Claude
   * API, paid per use; lead details are sent to Anthropic (ADR 0037).
   */
  @IsIn(['none', 'ollama', 'anthropic'])
  LLM_PROVIDER = 'none';

  /** A key from the Claude Console (platform.claude.com). Secret: set it on the server only. */
  @ValidateIf((e: Env) => e.LLM_PROVIDER === 'anthropic')
  @IsString()
  @MinLength(20)
  ANTHROPIC_API_KEY?: string;

  /** A current Claude model (Claude 5 family). It decides the price of each question. */
  @Matches(/^claude-[a-z0-9-]+$/, { message: 'ANTHROPIC_MODEL must be a Claude model id, e.g. claude-opus-5-6' })
  ANTHROPIC_MODEL = 'claude-opus-5-6';

  @Matches(/^https?:\/\/\S+$/, { message: 'ANTHROPIC_BASE_URL must be an http(s) address' })
  ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

  @IsString()
  OLLAMA_URL = 'http://localhost:11434';

  /** A model pulled into Ollama, e.g. llama3.2 or qwen2.5:7b. */
  @IsString()
  OLLAMA_MODEL = 'llama3.2';

  @Type(() => Number)
  @IsInt()
  LLM_TIMEOUT_SECONDS = 60;

  /** How many questions each member may ask the AI assistant in an hour. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ASSISTANT_QUESTIONS_PER_HOUR = 30;

  /**
   * none | local | s3. Where customer documents are stored. local is a folder on the API server (free);
   * s3 is any S3-compatible store: a self-hosted server, AWS S3 or Cloudflare R2.
   */
  @IsIn(['none', 'local', 's3'])
  STORAGE_PROVIDER = 'none';

  /** The folder for STORAGE_PROVIDER=local. Keep it outside the web root and back it up. */
  @IsOptional()
  @IsString()
  STORAGE_LOCAL_DIR?: string;

  @ValidateIf((e: Env) => e.STORAGE_PROVIDER === 's3')
  @IsString()
  @MinLength(3)
  S3_BUCKET?: string;

  /** For a self-hosted server or R2, e.g. http://localhost:9000; leave empty for AWS S3. */
  @IsOptional()
  @IsString()
  S3_ENDPOINT?: string;

  @IsString()
  S3_REGION = 'us-east-1';

  @ValidateIf((e: Env) => e.STORAGE_PROVIDER === 's3')
  @IsString()
  @MinLength(3)
  S3_ACCESS_KEY_ID?: string;

  @ValidateIf((e: Env) => e.STORAGE_PROVIDER === 's3')
  @IsString()
  @MinLength(8)
  S3_SECRET_ACCESS_KEY?: string;

  /** true for most self-hosted servers (bucket in the path); false for AWS S3 virtual-hosted buckets. */
  @IsIn(['true', 'false'])
  S3_FORCE_PATH_STYLE = 'true';

  /**
   * none | clamav. Virus scan of every uploaded document before it is stored. clamav is the free,
   * self-hosted ClamAV daemon (docker compose --profile scan up -d). With none, files are stored
   * and labelled "not scanned".
   */
  @IsIn(['none', 'clamav'])
  MALWARE_SCAN_PROVIDER = 'none';

  /** clamd address, e.g. tcp://localhost:3310 */
  @ValidateIf((e: Env) => e.MALWARE_SCAN_PROVIDER === 'clamav')
  @Matches(/^tcp:\/\/[^\s/:]+(:\d+)?\/?$/, { message: 'CLAMAV_URL must look like tcp://localhost:3310' })
  CLAMAV_URL = 'tcp://localhost:3310';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  CLAMAV_TIMEOUT_SECONDS = 30;

  /** Largest document upload, in megabytes. */
  @Type(() => Number)
  @IsInt()
  DOCUMENT_MAX_MB = 15;

  /** The Meta app's App Secret: checks the X-Hub-Signature-256 of every webhook call. */
  @ValidateIf((e: Env) => e.META_LEADS_PROVIDER === 'graph' || e.WHATSAPP_PROVIDER === 'cloud' || e.SOCIAL_PROVIDER === 'graph')
  @IsString()
  @MinLength(16)
  META_APP_SECRET?: string;

  /** The Verify Token typed into the Meta app's webhook settings. */
  @ValidateIf((e: Env) => e.META_LEADS_PROVIDER === 'graph' || e.WHATSAPP_PROVIDER === 'cloud')
  @IsString()
  @MinLength(16)
  META_VERIFY_TOKEN?: string;

  @IsString()
  META_GRAPH_URL = 'https://graph.facebook.com';

  @Matches(/^v\d+\.\d+$/)
  META_GRAPH_VERSION = 'v25.0';

  /**
   * 32 random bytes, base64 (openssl rand -base64 32). Encrypts credentials that organizations give
   * the app, such as a Facebook Page token. Without it such credentials cannot be saved.
   */
  @IsOptional()
  @Matches(/^[A-Za-z0-9+/]{43}=$/, { message: 'SECRETS_KEY must be 32 bytes in base64 (openssl rand -base64 32)' })
  SECRETS_KEY?: string;

  /**
   * System roles whose members must use an authenticator app (TOTP) before they can work.
   * Comma-separated role keys; empty turns the requirement off. Needs SECRETS_KEY, which seals the
   * TOTP secrets; in production the app refuses to start with a requirement and no SECRETS_KEY.
   */
  @IsString()
  @Matches(/^[a-z_]*(,[a-z_]+)*$/, { message: 'MFA_REQUIRED_ROLES must be comma-separated role keys, e.g. org_owner,org_admin,finance' })
  MFA_REQUIRED_ROLES = 'org_owner,org_admin,finance';

  /**
   * none | log | twilio | whatsapp. Sends two-step sign-in codes by text. log prints them (development
   * only; treated as none in production). twilio sends SMS; whatsapp sends an approved authentication template.
   */
  @IsIn(['none', 'log', 'twilio', 'whatsapp'])
  SMS_PROVIDER = 'none';

  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'twilio')
  @IsString()
  @MinLength(10)
  TWILIO_ACCOUNT_SID?: string;

  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'twilio')
  @IsString()
  @MinLength(16)
  TWILIO_AUTH_TOKEN?: string;

  /** The sending number (E.164) or messaging service id. */
  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'twilio')
  @IsString()
  @MinLength(3)
  TWILIO_FROM?: string;

  @IsOptional()
  @IsString()
  TWILIO_API_URL?: string;

  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'whatsapp')
  @IsString()
  @MinLength(5)
  WHATSAPP_OTP_PHONE_NUMBER_ID?: string;

  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'whatsapp')
  @IsString()
  @MinLength(20)
  WHATSAPP_OTP_ACCESS_TOKEN?: string;

  /** Name of an approved WhatsApp authentication template with a copy-code button. */
  @ValidateIf((e: Env) => e.SMS_PROVIDER === 'whatsapp')
  @IsString()
  @MinLength(1)
  WHATSAPP_OTP_TEMPLATE?: string;

  @IsString()
  WHATSAPP_OTP_LANGUAGE = 'en';

  /** false stops background jobs (the SLA sweep) in this process. Tests run with false. */
  @IsIn(['true', 'false'])
  JOBS_ENABLED = 'true';
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const env = plainToInstance(Env, raw, { enableImplicitConversion: true });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length) {
    const msg = errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`).join('; ');
    throw new Error(`Invalid environment: ${msg}`);
  }
  if (env.NODE_ENV === NodeEnv.production && env.MFA_REQUIRED_ROLES && !env.SECRETS_KEY) {
    throw new Error('Invalid environment: SECRETS_KEY is required when MFA_REQUIRED_ROLES is set (it seals the authenticator secrets)');
  }
  if (env.NODE_ENV === NodeEnv.production && env.SOCIAL_PROVIDER === 'simulator') {
    throw new Error('Invalid environment: SOCIAL_PROVIDER=simulator is for development and testing; use none or graph in production');
  }
  return env;
}
