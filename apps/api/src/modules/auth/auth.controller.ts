import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AllowWithoutMfa, Public, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  ForgotPasswordDto,
  LoginDto,
  MfaChannelDto,
  MfaCodeDto,
  MfaDisableDto,
  MfaSendDto,
  MfaSmsSetupDto,
  MfaVerifyDto,
  ResetPasswordDto,
  SwitchOrganizationDto,
} from './auth.dto';
import { AuthService, IssuedSession, RequestMeta } from './auth.service';
import type { MfaState } from './mfa/mfa.service';
import { MfaService } from './mfa/mfa.service';
import { PasswordResetService } from './password-reset.service';

export const REFRESH_COOKIE = 'reos_rt';
const COOKIE_PATH = '/api/v1/auth';

@ApiTags('auth')
@Controller()
export class AuthController {
  private readonly secureCookie: boolean;

  constructor(
    private readonly auth: AuthService,
    private readonly db: PrismaService,
    private readonly resets: PasswordResetService,
    private readonly mfa: MfaService,
    config: ConfigService,
  ) {
    this.secureCookie = config.get('NODE_ENV') === 'production';
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.login(dto, meta(req));
    // Accounts with MFA get a short-lived challenge instead of a session: no cookie, no access token.
    if ('challenge' in result) return result.challenge;
    return this.withCookie(res, result.issued);
  }

  /** Sends the sign-in code by email or SMS/WhatsApp for a challenge from /auth/login. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/mfa/send')
  @HttpCode(200)
  sendMfaCode(@Body() dto: MfaSendDto) {
    return this.auth.sendMfaCode(dto.mfaToken, dto.method);
  }

  /** Second step for accounts with two-step sign-in: the challenge from /auth/login plus a code. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/mfa/verify')
  @HttpCode(200)
  async verifyMfa(@Body() dto: MfaVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.withCookie(res, await this.auth.verifyMfa(dto.mfaToken, dto.code, meta(req)));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.withCookie(res, await this.auth.refresh(readCookie(req), meta(req)));
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(readCookie(req));
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  /** Always 202 with no body, whether or not the email has an account. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('auth/password/forgot')
  @HttpCode(202)
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    await this.resets.requestReset(dto.email, meta(req));
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/password/reset')
  @HttpCode(204)
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    await this.resets.reset(dto.token, dto.password, meta(req));
  }

  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Get('me')
  async me(@Tenant() ctx: TenantContext, @Req() req: Request & { mfa?: MfaState }) {
    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: ctx.userId } }));
    const memberships = await this.auth.activeMemberships(ctx.userId);
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName },
      activeOrganizationId: ctx.organizationId,
      membershipId: ctx.membershipId,
      permissions: [...ctx.permissions].sort(),
      scope: ctx.scope,
      organizations: memberships.map((m) => m.organization),
      mfa: req.mfa ?? { enabled: false, required: false },
    };
  }

  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Get('me/mfa')
  mfaStatus(@Tenant() ctx: TenantContext, @Req() req: Request & { mfa?: MfaState }) {
    return this.mfa.status(ctx, !!req.mfa?.required);
  }

  /** Returns a new secret and otpauth URL for the authenticator app; nothing changes until /me/mfa/enable. */
  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/setup')
  @HttpCode(200)
  setupMfa(@Tenant() ctx: TenantContext) {
    return this.mfa.beginSetup(ctx);
  }

  /** Confirms setup with the first code. Returns ten recovery codes, shown only this once. */
  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/enable')
  @HttpCode(200)
  enableMfa(@Tenant() ctx: TenantContext, @Body() dto: MfaCodeDto) {
    return this.mfa.enable(ctx, dto.code);
  }

  /** Email: sends a code to the account email. Confirm it with /me/mfa/email/enable. */
  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/mfa/email/setup')
  @HttpCode(200)
  setupEmail(@Tenant() ctx: TenantContext) {
    return this.mfa.sendSetupCode(ctx, 'email');
  }

  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/email/enable')
  @HttpCode(200)
  enableEmail(@Tenant() ctx: TenantContext, @Body() dto: MfaCodeDto) {
    return this.mfa.enableCodeMethod(ctx, 'email', dto.code);
  }

  /** SMS or WhatsApp: sends a code to the number given. Confirm it with /me/mfa/sms/enable. */
  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/mfa/sms/setup')
  @HttpCode(200)
  setupSms(@Tenant() ctx: TenantContext, @Body() dto: MfaSmsSetupDto) {
    return this.mfa.sendSetupCode(ctx, 'sms', dto.phone);
  }

  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/sms/enable')
  @HttpCode(200)
  enableSms(@Tenant() ctx: TenantContext, @Body() dto: MfaCodeDto) {
    return this.mfa.enableCodeMethod(ctx, 'sms', dto.code);
  }

  /** Sends a code by email or SMS to confirm a change here (new recovery codes, turning a method off). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/mfa/send-code')
  @HttpCode(200)
  sendConfirmCode(@Tenant() ctx: TenantContext, @Body() dto: MfaChannelDto) {
    return this.mfa.sendConfirmCode(ctx, dto.method);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/recovery-codes')
  @HttpCode(200)
  regenerateRecoveryCodes(@Tenant() ctx: TenantContext, @Body() dto: MfaCodeDto) {
    return this.mfa.regenerateRecoveryCodes(ctx, dto.code);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/mfa/disable')
  @HttpCode(204)
  async disableMfa(@Tenant() ctx: TenantContext, @Body() dto: MfaDisableDto, @Req() req: Request & { mfa?: MfaState }) {
    await this.mfa.disable(ctx, !!req.mfa?.required, dto.password, dto.code, dto.method);
  }

  @ApiBearerAuth()
  @AllowWithoutMfa()
  @Post('me/switch-organization')
  @HttpCode(200)
  async switchOrganization(
    @Tenant() ctx: TenantContext,
    @Body() dto: SwitchOrganizationDto,
    @Req() req: Request & { sessionId?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.withCookie(res, await this.auth.switchOrganization(ctx.userId, req.sessionId!, dto.organizationId, meta(req)));
  }

  private withCookie(res: Response, issued: IssuedSession) {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, {
      httpOnly: true,
      secure: this.secureCookie,
      sameSite: 'lax',
      path: COOKIE_PATH,
      expires: issued.refreshExpiresAt,
    });
    return issued.session;
  }
}

function readCookie(req: Request): string | undefined {
  return (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
}

export function meta(req: Request): RequestMeta {
  const id: unknown = (req as { id?: unknown }).id;
  return {
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    requestId: typeof id === 'string' || typeof id === 'number' ? String(id) : undefined,
  };
}
