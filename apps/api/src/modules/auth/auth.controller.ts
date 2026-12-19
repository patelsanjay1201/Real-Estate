import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public, Tenant } from '../../common/decorators';
import type { TenantContext } from '../../common/tenant-context';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ForgotPasswordDto, LoginDto, ResetPasswordDto, SwitchOrganizationDto } from './auth.dto';
import { AuthService, IssuedSession, RequestMeta } from './auth.service';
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
    config: ConfigService,
  ) {
    this.secureCookie = config.get('NODE_ENV') === 'production';
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.withCookie(res, await this.auth.login(dto, meta(req)));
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
  @Get('me')
  async me(@Tenant() ctx: TenantContext) {
    const user = await this.db.global((tx) => tx.user.findUniqueOrThrow({ where: { id: ctx.userId } }));
    const memberships = await this.auth.activeMemberships(ctx.userId);
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName },
      activeOrganizationId: ctx.organizationId,
      membershipId: ctx.membershipId,
      permissions: [...ctx.permissions].sort(),
      scope: ctx.scope,
      organizations: memberships.map((m) => m.organization),
    };
  }

  @ApiBearerAuth()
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
