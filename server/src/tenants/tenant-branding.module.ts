import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Module,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Role } from '@prisma/client';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { StorageService } from '../storage/storage.service';

/**
 * 상사 제 간판 — 상호·로고·대문 사진.
 *
 * 이 제품은 카비어가 만들어 상사에게 주는 것이지만, 상사 직원 눈에는 **자기 회사
 * 전산**으로 보여야 한다. 왼쪽 위에 "카비어 비즈"가 박혀 있으면 남의 물건을 빌려
 * 쓰는 기분이 들고, 사장님이 거래처 앞에서 화면을 펼치기도 어렵다.
 *
 * ⚠ 간판은 **상사 DB 가 아니라 control DB 의 Tenant 행**에 있다. 로그인할 때 상사를
 *   찾는 자리와 같은 표다 — 상사 DB 에 두면 로그인 전에는 읽을 수 없다.
 *
 * ⚠ 고치는 건 늘 **자기 상사 행 하나**뿐이다. 번호를 body 로 받지 않는다 — 받으면
 *   남의 상사 간판을 바꿔 달 수 있다.
 */

const LOGO_FOLDER = 'tenant/logo';
const COVER_FOLDER = 'tenant/cover';
/** 로고는 작아야 한다. 큰 파일을 왼쪽 위에 걸면 모든 화면이 그만큼 늦게 뜬다. */
const MAX_LOGO = 2 * 1024 * 1024;
const MAX_COVER = 8 * 1024 * 1024;

const IMAGE_MIME = /^image\/(png|jpe?g|webp|gif|svg\+xml)$/i;

function imageOnly(file: { mimetype?: string }, cb: (e: Error | null, ok: boolean) => void): void {
  if (file?.mimetype && IMAGE_MIME.test(file.mimetype)) return cb(null, true);
  cb(new BadRequestException('사진 파일만 올릴 수 있습니다(PNG·JPG·WEBP).'), false);
}

@Controller('tenant/branding')
export class TenantBrandingController {
  constructor(
    private readonly control: ControlPrismaService,
    private readonly storage: StorageService,
  ) {}

  /** 지금 걸려 있는 간판. 로그인 응답에도 실려 가지만, 바꾼 뒤 다시 읽을 자리가 필요하다. */
  @Get()
  async read(@CurrentUser() user: AuthUser) {
    const t = await this.control.tenant.findUnique({
      where: { id: user.tenantId },
      select: { id: true, code: true, name: true, logoUrl: true, coverUrl: true },
    });
    if (!t) throw new ForbiddenException('상사를 찾을 수 없습니다.');
    return t;
  }

  /** 상호 바꾸기. code(영문 코드)는 못 바꾼다 — 카비어 발주사 코드와 묶여 있다. */
  @Roles(Role.ADMIN)
  @Patch()
  async rename(@CurrentUser() user: AuthUser, @Body() body: { name?: string }) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) throw new BadRequestException('상호를 적어 주세요.');
    if (name.length > 40) throw new BadRequestException('상호가 너무 깁니다(40자까지).');
    await this.control.tenant.update({ where: { id: user.tenantId }, data: { name } });
    return { ok: true, name };
  }

  @Roles(Role.ADMIN)
  @Post('logo')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_LOGO, files: 1 },
      fileFilter: (_req, file, cb) => imageOnly(file, cb),
    }),
  )
  async uploadLogo(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.replace(user.tenantId, file, 'logoUrl', LOGO_FOLDER);
  }

  @Roles(Role.ADMIN)
  @Post('cover')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_COVER, files: 1 },
      fileFilter: (_req, file, cb) => imageOnly(file, cb),
    }),
  )
  async uploadCover(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.replace(user.tenantId, file, 'coverUrl', COVER_FOLDER);
  }

  /** 올린 것을 내리고 기본 간판으로 돌아간다. */
  @Roles(Role.ADMIN)
  @Post('clear')
  async clear(@CurrentUser() user: AuthUser, @Body() body: { field?: 'logoUrl' | 'coverUrl' }) {
    const field = body?.field === 'coverUrl' ? 'coverUrl' : 'logoUrl';
    const before = await this.control.tenant.findUnique({
      where: { id: user.tenantId },
      select: { logoUrl: true, coverUrl: true },
    });
    await this.control.tenant.update({ where: { id: user.tenantId }, data: { [field]: null } });
    // 지우는 건 DB 를 고친 뒤에 — 먼저 지웠다가 DB 가 실패하면 깨진 주소가 남는다
    await this.storage.remove(before?.[field] ?? '').catch(() => undefined);
    return { ok: true, [field]: null };
  }

  private async replace(
    tenantId: number,
    file: Express.Multer.File,
    field: 'logoUrl' | 'coverUrl',
    folder: string,
  ) {
    if (!file) throw new BadRequestException('올릴 사진이 없습니다.');
    const before = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { logoUrl: true, coverUrl: true },
    });
    const url = await this.storage.save(file, folder);
    await this.control.tenant.update({ where: { id: tenantId }, data: { [field]: url } });
    // 옛 사진은 DB 가 새 주소를 받은 뒤에 치운다. 실패해도 화면은 멀쩡해야 한다.
    const old = before?.[field];
    if (old && old !== url) await this.storage.remove(old).catch(() => undefined);
    return { ok: true, [field]: url };
  }
}

@Module({ controllers: [TenantBrandingController] })
export class TenantBrandingModule {}
