import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { Role, SignupStatus } from '@prisma/client';
import { AuthService } from './auth.service';
import { ChangePasswordDto, LinkEmployeeDto, LoginDto, SocialLoginDto } from './dto/login.dto';
import {
  ApproveOwnerSignupDto,
  OwnerSignupDto,
  OwnerSignupStatusDto,
  RejectOwnerSignupDto,
  ReviewSignupDto,
  SignupDto,
} from './dto/signup.dto';
import { Public } from './public.decorator';
import { Roles } from './roles.decorator';
import { CurrentUser, type AuthUser } from './current-user.decorator';

/**
 * 사업자등록증 사본 — 받아 줄 크기와 종류.
 *
 * 로그인 전에 받는 파일이라 넉넉하게 열어 두면 안 된다. 홈택스에서 내리면 PDF,
 * 폰으로 찍으면 JPG·HEIC 다. 6MB면 스캔 한 장은 충분히 들어간다.
 */
const MAX_LICENSE_SIZE = 6 * 1024 * 1024;
const LICENSE_MIME = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp', 'application/pdf']);

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  /** 회원가입 신청 — 로그인 전이라 열어둔다. 승인 전에는 로그인되지 않는다. */
  @Public()
  @Post('signup')
  @HttpCode(200)
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto);
  }

  /**
   * 가입 화면에 뿌릴 상사 목록 — 로그인 전이라 열어둔다.
   *
   * 코드와 상호만 내보낸다. 직원이 "우리 상사"를 골라야 가입 신청이 엉뚱한 상사
   * 관리자에게 가지 않는다.
   */
  @Public()
  @Get('shops')
  shops() {
    return this.auth.listShops();
  }

  /** 대기 중인 가입 신청 — 관리자만 */
  @Roles(Role.ADMIN)
  @Get('signups')
  signups(@Query('status') status?: SignupStatus) {
    return this.auth.listSignups(status);
  }

  @Roles(Role.ADMIN)
  @Post('signups/:id/review')
  @HttpCode(200)
  reviewSignup(@Param('id') id: string, @Body() dto: ReviewSignupDto) {
    return this.auth.reviewSignup(id, dto);
  }

  /**
   * 상사 개설 신청 — 로그인 전이라 열어둔다.
   *
   * 계정도 상사도 만들지 않는다. 신청만 쌓고 사람이 확인해 손으로 연다.
   *
   * ⚠ multipart 다 — 사업자등록증 사본이 같이 온다. 그래서 @Body 로 오는 값은
   *   전부 문자열이고, 파일은 메모리에 담았다가 바로 S3 로 넘긴다(상자 디스크에
   *   쌓이면 2026-09-28 처럼 디스크가 꽉 찬다).
   */
  @Public()
  @Post('owner-signup')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('bizLicense', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_LICENSE_SIZE, files: 1 },
      fileFilter: (_req, file, cb) => {
        if (!LICENSE_MIME.has(file.mimetype.toLowerCase())) {
          cb(new BadRequestException('사업자등록증은 사진(JPG·PNG) 또는 PDF로 올려 주세요.'), false);
          return;
        }
        cb(null, true);
      },
    }),
  )
  ownerSignup(
    @Body() dto: OwnerSignupDto,
    @UploadedFile() bizLicense: Express.Multer.File | undefined,
    @Req() req: Request,
  ) {
    return this.auth.ownerSignup(dto, bizLicense, req.ip ?? '');
  }

  /**
   * 내 신청이 어떻게 됐는지 — 로그인 전이라 열어둔다.
   *
   * ⚠ GET 이 아니라 POST 다. 사업자등록번호를 주소줄에 실으면 접속 기록·중간 캐시·
   *   브라우저 방문기록에 그대로 남는다.
   * ⚠ 경로가 `owner-signup/status` 다. 관리자용은 `owner-signups`(복수) 라서 겹치지
   *   않는다 — 둘을 같은 말로 맞추면 :id 자리에 'status' 가 들어가 뚫린다.
   */
  @Public()
  @Post('owner-signup/status')
  @HttpCode(200)
  ownerSignupStatus(@Body() dto: OwnerSignupStatusDto, @Req() req: Request) {
    return this.auth.ownerSignupStatus(dto, req.ip ?? '');
  }

  /** 들어온 상사 개설 신청 — 관리자만 */
  @Roles(Role.ADMIN)
  @Get('owner-signups')
  ownerSignups(@Query('status') status?: SignupStatus) {
    return this.auth.listOwnerSignups(status);
  }

  /**
   * 사업자등록증 사본 보기 — 관리자만.
   *
   * 공개 주소를 내주지 않고 서버가 내용을 직접 실어 보낸다. 사업자등록증에는
   * 대표자 성명·주소·등록번호가 같이 찍혀 있어서, 주소로 내주면 그 주소를 받은
   * 누구나 로그인 없이 열 수 있다.
   */
  @Roles(Role.ADMIN)
  @Get('owner-signups/:id/license')
  async ownerSignupLicense(@Param('id') id: string, @Res() res: Response) {
    const file = await this.auth.ownerSignupLicense(id);
    res.setHeader('Content-Type', file.contentType);
    // 중간 캐시·브라우저에 남기지 않는다.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'inline');
    res.send(file.body);
  }

  /**
   * 상사 개설 승인 — 여기서 상사가 실제로 열린다.
   *
   * ⚠ @Roles(Role.ADMIN) 만으로는 모자라서 서비스에서 "카비어 운영자(1번 상사)인가" 를
   *   한 번 더 본다. 상사마다 대표님이 ADMIN 이라, 역할만 보면 2번 상사 대표님이
   *   남의 사업자등록증을 열고 3번 상사를 열 수 있다.
   *
   * ⚠ 수십 초 걸린다(새 DB 에 마이그레이션 140개). 중간에 끊겨도 다시 누르면 이어 한다.
   */
  @Roles(Role.ADMIN)
  @Post('owner-signups/:id/approve')
  @HttpCode(200)
  approveOwnerSignup(@Param('id') id: string, @Body() dto: ApproveOwnerSignupDto) {
    return this.auth.approveOwnerSignup(id, dto);
  }

  @Roles(Role.ADMIN)
  @Post('owner-signups/:id/reject')
  @HttpCode(200)
  rejectOwnerSignup(@Param('id') id: string, @Body() dto: RejectOwnerSignupDto) {
    return this.auth.rejectOwnerSignup(id, dto);
  }

  /** 대표님 임시 비밀번호 재발급 — 승인이 중간에 끊겨 비밀번호를 못 받았을 때. */
  @Roles(Role.ADMIN)
  @Post('owner-signups/:id/reset-owner-password')
  @HttpCode(200)
  resetOwnerPassword(@Param('id') id: string) {
    return this.auth.resetOwnerPassword(id);
  }

  @Public()
  @Post('social')
  @HttpCode(200)
  social(@Body() dto: SocialLoginDto) {
    return this.auth.socialLogin(dto);
  }

  /**
   * carvior.store 에서 넘어오신 분 — 표 하나로 들어오신다.
   *
   * 저쪽에 이미 로그인해 계신 분이라 여기서 또 로그인하실 이유가 없다.
   * 표는 90초짜리고, 주소 뒤(#)에 실려 와서 서버 기록에는 남지 않는다.
   */
  @Public()
  @Post('carvior')
  @HttpCode(200)
  carvior(@Body() body: { token?: string }) {
    return this.auth.carviorLogin((body?.token ?? '').trim());
  }
  @Public()
  @Post('link')
  @HttpCode(200)
  link(@Body() body: LinkEmployeeDto & { pendingToken: string }) {
    return this.auth.linkEmployee(body.pendingToken, body.employeeId);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  @Post('password')
  @HttpCode(204)
  async changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    await this.auth.changePassword(user.id, dto);
  }
}
