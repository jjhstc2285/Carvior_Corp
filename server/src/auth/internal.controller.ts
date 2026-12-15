import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { SignupStatus } from '@prisma/client';
import { AuthService } from './auth.service';
import { ApproveOwnerSignupDto, RejectOwnerSignupDto } from './dto/signup.dto';
import { InternalKeyGuard } from './internal-key.guard';
import { Public } from './public.decorator';
import { PLATFORM_TENANT_ID, runAsPlatformOperator } from '../tenants/tenant-context';

/**
 * 카비어 어드민(대시보드)이 부르는 자리 — 상사 개설 신청을 보고 연다.
 *
 * 왜 따로 뒀나 — 상사 개설 신청은 **카비어가** 받는 것이지 상사가 받는 게 아니다.
 * 그런데 지금까지는 biz 안에만 있어서, 보려면 애니원 대표님 계정으로 들어가야 했다.
 * 상사가 열 곳이 되어도 신청함은 하나뿐인데 1번 상사 안에 있는 꼴이라 이상하다.
 * 카비어 어드민에서 제휴신청 옆에 나란히 두는 게 맞다.
 *
 * 인증 —
 *  · @Public() 으로 사람 토큰 검사(JwtAuthGuard)는 건너뛴다. 카비어 운영자는 biz 에
 *    가입한 사람이 아니라서 줄 토큰이 없다.
 *  · 대신 @UseGuards(InternalKeyGuard) 로 서버끼리 아는 열쇠를 본다.
 *  · 브라우저가 직접 부르지 않는다. carvior-back 이 대시보드 관리자 세션을 먼저
 *    확인하고 나서 여기로 넘긴다 — 열쇠는 그 서버 안에만 있다.
 *
 * 상사 문맥 —
 *  토큰이 없으니 tid 도 없다. 그래서 runAsPlatformOperator(PLATFORM_TENANT_ID) 로 직접 감싼다.
 *  감싸지 않으면 상사가 둘이 된 순간 "상사가 정해지지 않은 자리"로 터지고,
 *  하나뿐인 동안에는 우연히 되다가 둘째 상사를 여는 날 멈춘다 — 제일 나쁜 순서다.
 *  서비스 쪽 guardPlatformAdmin() 이 바로 이 값을 보므로 검사도 그대로 걸린다.
 */
@Public()
@UseGuards(InternalKeyGuard)
@Controller('internal/owner-signups')
export class InternalOwnerSignupController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  list(@Query('status') status?: SignupStatus) {
    return runAsPlatformOperator(PLATFORM_TENANT_ID, () => this.auth.listOwnerSignups(status));
  }

  /**
   * 사업자등록증 사본 — 주소를 내주지 않고 내용을 그대로 실어 보낸다.
   * 대표자 성명·주소·등록번호가 같이 찍혀 있어서, 주소로 내주면 그걸 받은 누구나 연다.
   */
  @Get(':id/license')
  async license(@Param('id') id: string, @Res() res: Response) {
    const file = await runAsPlatformOperator(PLATFORM_TENANT_ID, () => this.auth.ownerSignupLicense(id));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'inline');
    res.send(file.body);
  }

  /**
   * 승인 — 여기서 상사가 실제로 열린다.
   *
   * ⚠ 수십 초 걸린다(새 DB 에 마이그레이션 140개). 중간에 끊겨도 다시 누르면 이어 한다.
   *   부르는 쪽(carvior-back)의 타임아웃을 넉넉히 잡아야 한다.
   */
  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id') id: string, @Body() dto: ApproveOwnerSignupDto) {
    return runAsPlatformOperator(PLATFORM_TENANT_ID, () => this.auth.approveOwnerSignup(id, dto));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: RejectOwnerSignupDto) {
    return runAsPlatformOperator(PLATFORM_TENANT_ID, () => this.auth.rejectOwnerSignup(id, dto));
  }

  /** 대표님 임시 비밀번호 재발급 — 승인이 중간에 끊겨 비밀번호를 못 받았을 때. */
  @Post(':id/reset-owner-password')
  @HttpCode(200)
  resetOwnerPassword(@Param('id') id: string) {
    return runAsPlatformOperator(PLATFORM_TENANT_ID, () => this.auth.resetOwnerPassword(id));
  }
}
