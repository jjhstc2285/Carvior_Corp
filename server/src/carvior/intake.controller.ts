import { Body, Controller, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { IsArray, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '../auth/public.decorator';
import { InternalKeyGuard } from '../auth/internal-key.guard';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { REALTIME_EVENT, RealtimeGateway } from '../realtime/realtime.gateway';
import { runForTenant } from '../tenants/tenant-context';

/*
  ⚠ DTO 는 컨트롤러보다 **위**에 있어야 한다.

  @Body() dto: IntakeNotifyDto 의 타입은 emitDecoratorMetadata 로 클래스를 만드는
  그 순간에 읽힌다. 아래에 두면 아직 선언 전이라
  'Cannot access IntakeNotifyDto before initialization' 로 **서버가 안 뜬다.**
  tsc 도 nest build 도 통과하고, pm2 로그에만 찍힌다 — 실제로 그렇게 한 번 내렸다.

  ValidationPipe 가 whitelist·forbidNonWhitelisted 로 돌고 있다 — 여기 안 적은 칸은
  그냥 버려지는 게 아니라 **요청 자체가 막힌다.** 저쪽이 칸을 하나 더 보내기 시작하면
  알림이 통째로 멈추므로, 쓰지 않더라도 받을 칸은 적어 둔다.
*/
export class IntakeNotifyDto {
  /** 발주사 코드 — 이 값으로 상사를 찾는다. 없으면 아무 데도 안 보낸다. */
  @IsOptional() @IsString() @MaxLength(40) source?: string;

  @IsOptional() @IsInt() id?: number;
  @IsOptional() @IsString() @MaxLength(30) carNumber?: string;
  @IsOptional() @IsString() @MaxLength(60) carModel?: string;
  @IsOptional() @IsString() @MaxLength(40) preferredDateTime?: string;
  @IsOptional() @IsString() @MaxLength(191) address?: string;

  /** 일정이 안 잡힌 채로 받은 건 — 화면에서 따로 보여준다. */
  @IsOptional() unconfirmed?: boolean;
}

export class IntakeChangeDto {
  @IsOptional() @IsString() @MaxLength(40) source?: string;

  @IsOptional() @IsInt() id?: number;
  @IsOptional() @IsString() @MaxLength(30) carNumber?: string;
  @IsOptional() @IsString() @MaxLength(60) carModel?: string;

  /** 무엇이 바뀌었는지 — '일정' · '담당 평가사' · '진행 상태' · '방문 장소' */
  @IsOptional() @IsArray() changed?: string[];

  @IsOptional() @IsString() @MaxLength(40) preferredDateTime?: string;
  @IsOptional() @IsString() @MaxLength(30) driverName?: string;
  @IsOptional() @IsString() @MaxLength(20) status?: string;
}

/**
 * 카비어에 생긴 우리 상사 검차 소식을 그 상사 화면에 바로 띄운다.
 *
 * 두 가지가 들어온다.
 *   새 접수   — 방금 접수됐다.
 *   변경      — 평가사가 시간을 조율했거나, 담당이 붙었거나, 취소됐다.
 *
 * 왜 필요한가
 * -----------
 * 지금까지 접수 소식은 카비어 운영 채팅방(웹훅) 한 곳으로만 갔다. 상사 입장에서는
 * 자기가 맡긴 차가 어떻게 돼 가는지 보려면 검차 목록을 새로고침하는 수밖에 없었다.
 * 특히 **일정 변경**이 그렇다 — 모르고 있으면 차주에게 다른 시간을 말하게 된다.
 *
 * 왜 상사마다 갈라 보내는가
 * -------------------------
 * 내용에 차량번호·연락처·주소가 들어 있다. 상사를 안 가리고 쏘면 남의 상사 화면에
 * 남의 고객 자료가 뜬다. 그래서 **발주사 코드로 상사를 찾지 못하면 아무 데도 보내지
 * 않는다** — 모르는 채로 보내는 것보다 안 보내는 쪽이 낫다. 어차피 알림은 못 받으면
 * 사라지는 것이고, 건 자체는 카비어에 남아 목록으로 보인다.
 *
 * 인증
 * ----
 * 사람이 아니라 carvior-back 이 부른다. @Public() 으로 사람 토큰 검사를 건너뛰고,
 * InternalKeyGuard 로 서버끼리 아는 열쇠(BIZ_INTERNAL_KEY)를 본다.
 * 브라우저는 이 자리를 부르지 않는다 — 열쇠가 번들에 실리면 아무나 남의 상사 화면에
 * 가짜 접수를 띄울 수 있다.
 *
 * 실패해도 200 을 돌려준다
 * ------------------------
 * 부르는 쪽은 **접수를 처리하는 중**이다. 여기가 4xx 를 던지면 저쪽 로그가 빨개지는데,
 * 상사를 못 찾은 것은 저쪽 잘못이 아니다(아직 비즈를 안 쓰는 발주사가 더 많다).
 * 무엇 때문에 안 갔는지는 reason 으로 적어 돌려준다.
 */
@Public()
@UseGuards(InternalKeyGuard)
@Controller('internal/intake')
export class InternalIntakeController {
  private readonly logger = new Logger('intake-notify');

  constructor(
    private readonly control: ControlPrismaService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** 새 접수 */
  @Post()
  @HttpCode(200)
  async notify(@Body() dto: IntakeNotifyDto): Promise<{ ok: boolean; reason?: string }> {
    const found = await this.tenantFor(dto.source);
    if ('reason' in found) return { ok: false, reason: found.reason };

    await this.emit(found.id, REALTIME_EVENT.inspectionNew, {
      id: dto.id ?? null,
      carNumber: dto.carNumber ?? '',
      carModel: dto.carModel ?? '',
      preferredDateTime: dto.preferredDateTime ?? '',
      address: dto.address ?? '',
      unconfirmed: !!dto.unconfirmed,
    });

    this.logger.log(`신규 검차 접수를 ${dto.source} 상사에 띄웠습니다 (${dto.carNumber || '차량번호 미정'}).`);
    return { ok: true };
  }

  /**
   * 이미 접수된 건이 바뀌었다.
   *
   * 무엇이 바뀌었는지(changed)는 저쪽에서 앞뒤를 견줘 적어 보낸다. 여기서 다시
   * 따지지 않는다 — 비즈에는 그 건의 이전 모습이 없다.
   */
  @Post('change')
  @HttpCode(200)
  async change(@Body() dto: IntakeChangeDto): Promise<{ ok: boolean; reason?: string }> {
    const found = await this.tenantFor(dto.source);
    if ('reason' in found) return { ok: false, reason: found.reason };

    await this.emit(found.id, REALTIME_EVENT.inspectionChanged, {
      id: dto.id ?? null,
      carNumber: dto.carNumber ?? '',
      carModel: dto.carModel ?? '',
      changed: Array.isArray(dto.changed) ? dto.changed.slice(0, 6).map(String) : [],
      preferredDateTime: dto.preferredDateTime ?? '',
      driverName: dto.driverName ?? '',
      status: dto.status ?? '',
    });

    this.logger.log(
      `검차 변경을 ${dto.source} 상사에 띄웠습니다 (${dto.carNumber || '차량번호 미정'} — ${(dto.changed ?? []).join(', ')}).`,
    );
    return { ok: true };
  }

  /**
   * 발주사 코드로 상사를 찾는다.
   *
   * Tenant.code 가 carvior 의 발주사 코드(booking.source)와 같은 값이다 — 스키마
   * 주석에 그렇게 못 박혀 있다. 한쪽이 바뀌면 여기가 조용히 안 맞는다.
   */
  private async tenantFor(source?: string): Promise<{ id: number } | { reason: string }> {
    const code = (source ?? '').trim();
    if (!code) return { reason: 'no-source' };

    const tenant = await this.control.tenant.findUnique({
      where: { code },
      select: { id: true, active: true },
    });
    if (!tenant) return { reason: 'no-tenant' };
    if (!tenant.active) return { reason: 'inactive' };
    return { id: tenant.id };
  }

  /**
   * runForTenant 로 감싸야 한다.
   *
   * toAll() 은 "지금 어느 상사인가"를 문맥에서 읽어 방 이름을 짓는다(t<id>:all).
   * 감싸지 않으면 상사를 몰라서 아무 데도 안 보낸다 — 조용히 안 가는 쪽이라
   * 화면 어디에도 안 드러난다.
   */
  private emit(tenantId: number, event: (typeof REALTIME_EVENT)[keyof typeof REALTIME_EVENT], payload: unknown) {
    return runForTenant(tenantId, () => {
      this.realtime.toAll(event, payload);
      return Promise.resolve();
    });
  }
}
