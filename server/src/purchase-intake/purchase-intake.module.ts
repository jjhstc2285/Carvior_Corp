import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BrokerFeePayout, BrokerFeeType, NotificationType, Role } from '@prisma/client';
import { REALTIME_EVENT, RealtimeGateway } from '../realtime/realtime.gateway';
import { PushService } from '../push/push.service';
import { RealtimeModule } from '../realtime/realtime.module';
import { PushModule } from '../push/push.module';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { transferFeeOf } from '../settlements/settlement.calc';
import { formatDateOnly, formatDateOnlyOrNull, monthRange, toDateOnly, toDateOnlyOrNull, todayKst } from '../common/date.util';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { isValidPlate, normalizePlate, plateTailOf } from '../vehicles/vehicle.rules';
import { inferBodyType } from '../vehicles/body-type';
import { CarviorModule, CarviorService, type CarviorContract } from '../carvior/carvior.module';
import { TelegramService } from '../telegram/telegram.module';
import { purchaseCardText, type PurchaseCardRow } from './purchase-card';
import { runForAnyone } from '../tenants/tenant-context';

/** 카비어는 만원, 매입 관리는 원으로 적는다. */
const WON_PER_MANWON = 10000;

/**
 * 실차 확인 주행거리가 이만큼 벌어지면 관리자에게 알린다.
 *
 * 계기판을 잘못 읽거나 한 자리 빠뜨리는 일이 있어서 몇백 km 차이로는 알리지 않는다.
 * 천 단위로 벌어지면 적어 온 값과 실제가 다른 것이고, 그러면 매입가를 다시 봐야 한다.
 */
const MILEAGE_GAP_ALERT_KM = 1000;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 구전 지급방식 — 매입(BrokerFeeType)과 정산(BrokerFeePayout)이 이름만 다르고 같은 것이다.
 * 정산 줄을 만들 때 옮겨 담는다.
 */
const BROKER_FEE_PAYOUT: Record<BrokerFeeType, BrokerFeePayout> = {
  [BrokerFeeType.CASH]: BrokerFeePayout.CASH,
  [BrokerFeeType.WITHHOLD_3_3]: BrokerFeePayout.TAX_3_3,
  [BrokerFeeType.WITHHOLD_13_3]: BrokerFeePayout.TAX_13_3,
};
const MONTH_PATTERN = /^\d{4}-\d{2}$/;

// ── DTO ──────────────────────────────

export class CreatePurchaseIntakeDto {
  /** 되사온 차 — 같은 번호가 가까운 날짜에 있어도 그대로 넣는다 */
  @IsOptional() @IsBoolean() allowDuplicate?: boolean;

  @IsOptional() @Matches(DATE_PATTERN, { message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' }) date?: string;

  // 고객 이름·번호는 안 받아오는 경우가 있다(대리점에서 넘어온 차 등).
  // 그것 때문에 매입 기록 자체를 못 남기면 곤란하다. 차량번호와 차명만 있으면 된다.
  @IsOptional() @IsString() @MaxLength(20) customerPhone?: string;
  @IsOptional() @IsString() @MaxLength(30) customerName?: string;
  @IsOptional() @IsString() @MaxLength(120) source?: string;
  @IsOptional() @IsString() @MaxLength(60) inspector?: string;

  @IsString() @MaxLength(150) vehicleName!: string;
  @IsOptional() @IsString() @MaxLength(120) detailModel?: string;
  @IsString() @MaxLength(30) vehicleNumber!: string;
  @IsOptional() @IsString() @MaxLength(10) modelYear?: string;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: '최초등록일은 YYYY-MM-DD 형식이어야 합니다.' }) firstRegisteredOn?: string | null;
  @IsOptional() @IsString() @MaxLength(20) fuel?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) keyCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) mileage?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) checkedMileage?: number;
  /**
   * 상품화 — 실차를 보고 상품으로 낼 수 있게 손본 차.
   *
   * 차량 관리에 따로 목록을 두고 거기서 켰는데, 켜는 사람은 실차를 본 사람이고 그 사람은
   * 이 화면을 보고 있다. 본 자리에서 켠다.
   */
  @IsOptional() @IsBoolean() prepared?: boolean;

  // ── 실차 검차 ──
  @IsOptional() @IsString() @MaxLength(255) checkedItems?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) panelCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dentCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dentLargeCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) wheelCount?: number;
  @IsOptional() @IsString() @MaxLength(10) fuelLevel?: string;
  @IsOptional() @IsString() @MaxLength(500) reportUrl?: string;
  @IsOptional() @IsString() @MaxLength(10) prepVendor?: string;
  @IsOptional() @IsBoolean() imported?: boolean;

  @IsOptional() @IsString() @MaxLength(255) note?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) purchaseAmount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) brokerFee?: number;
  @IsOptional() @IsEnum(BrokerFeeType) brokerFeeType?: BrokerFeeType;
}

/** 수정용 — 등록용을 그대로 쓰면 한 칸만 고치는 요청이 필수값 누락으로 거절된다. */
export class UpdatePurchaseIntakeDto {
  /** 새로 넣을 때 쓰는 표시 — 수정에서는 아무 일도 안 한다(받아만 두고 버린다) */
  @IsOptional() @IsBoolean() allowDuplicate?: boolean;

  @IsOptional() @Matches(DATE_PATTERN, { message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' }) date?: string;

  @IsOptional() @IsString() @MaxLength(20) customerPhone?: string;
  @IsOptional() @IsString() @MaxLength(30) customerName?: string;
  @IsOptional() @IsString() @MaxLength(120) source?: string;
  @IsOptional() @IsString() @MaxLength(60) inspector?: string;

  @IsOptional() @IsString() @MaxLength(150) vehicleName?: string;
  @IsOptional() @IsString() @MaxLength(120) detailModel?: string;
  @IsOptional() @IsString() @MaxLength(30) vehicleNumber?: string;
  @IsOptional() @IsString() @MaxLength(10) modelYear?: string;
  @IsOptional() @Matches(/^(\d{4}-\d{2}-\d{2})?$/, { message: '최초등록일은 YYYY-MM-DD 형식이어야 합니다.' }) firstRegisteredOn?: string | null;
  @IsOptional() @IsString() @MaxLength(20) fuel?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) keyCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) mileage?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) checkedMileage?: number;
  /**
   * 상품화 — 실차를 보고 상품으로 낼 수 있게 손본 차.
   *
   * 차량 관리에 따로 목록을 두고 거기서 켰는데, 켜는 사람은 실차를 본 사람이고 그 사람은
   * 이 화면을 보고 있다. 본 자리에서 켠다.
   */
  @IsOptional() @IsBoolean() prepared?: boolean;

  // ── 실차 검차 ──
  @IsOptional() @IsString() @MaxLength(255) checkedItems?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) panelCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dentCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) dentLargeCount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) wheelCount?: number;
  @IsOptional() @IsString() @MaxLength(10) fuelLevel?: string;
  @IsOptional() @IsString() @MaxLength(500) reportUrl?: string;
  @IsOptional() @IsString() @MaxLength(10) prepVendor?: string;
  @IsOptional() @IsBoolean() imported?: boolean;

  @IsOptional() @IsString() @MaxLength(255) note?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) purchaseAmount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) brokerFee?: number;
  @IsOptional() @IsEnum(BrokerFeeType) brokerFeeType?: BrokerFeeType;
}

export class PurchaseIntakeQueryDto {
  @IsOptional() @Matches(MONTH_PATTERN, { message: 'month는 YYYY-MM 형식이어야 합니다.' }) month?: string;
  /**
   * 기간으로 볼 때 쓴다(반기 등). month 가 있으면 그쪽이 먼저다.
   * 부가세는 반기로 맞춰보기 때문에 달 하나로는 안 된다.
   */
  @IsOptional() @Matches(DATE_PATTERN, { message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' }) from?: string;
  @IsOptional() @Matches(DATE_PATTERN, { message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' }) to?: string;
  /** 고객이름·차량번호·차명·매입처 검색 */
  @IsOptional() @IsString() q?: string;
}

// ── Service ──────────────────────────────

@Injectable()
export class PurchaseIntakeService {
  private readonly logger = new Logger(PurchaseIntakeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly carvior: CarviorService,
    private readonly realtime: RealtimeGateway,
    private readonly push: PushService,
    private readonly telegram: TelegramService,
  ) {}

  /**
   * 실차 확인 주행거리가 처음 적은 것과 많이 벌어지면 관리자에게 알린다.
   *
   * 알림이 실패해도 저장은 되돌리지 않는다 — 확인 결과를 못 남기는 게 더 큰 문제다.
   */
  private async alertMileageGap(row: {
    vehicleNumber: string;
    vehicleName: string;
    mileage: number;
    checkedMileage: number;
    date: Date;
  }): Promise<void> {
    const gap = Math.abs(row.checkedMileage - row.mileage);
    if (row.checkedMileage <= 0 || gap < MILEAGE_GAP_ALERT_KM) return;

    try {
      const admins = await this.prisma.employee.findMany({
        where: { role: Role.ADMIN, active: true },
        select: { id: true },
      });
      if (admins.length === 0) return;

      const direction = row.checkedMileage > row.mileage ? '많습니다' : '적습니다';
      const message =
        `${row.vehicleNumber} ${row.vehicleName} — 실차 확인 주행거리가 ` +
        `${row.checkedMileage.toLocaleString()}km 로, 매입 시 ${row.mileage.toLocaleString()}km 보다 ` +
        `${gap.toLocaleString()}km ${direction}.`;

      // 관리자마다 한 건씩 — 각자 읽음 처리를 따로 한다(근태 알림과 같은 방식).
      await this.prisma.notification.createMany({
        data: admins.map((a) => ({
          type: NotificationType.MILEAGE_GAP,
          message,
          employeeId: a.id,
          date: row.date,
        })),
      });

      const adminIds = admins.map((a) => a.id);
      this.realtime.toEmployees(adminIds, REALTIME_EVENT.notification, {
        type: NotificationType.MILEAGE_GAP,
        message,
        date: formatDateOnly(row.date),
      });
      void this.push.sendToEmployees(adminIds, { title: '주행거리 차이', body: message });
    } catch (e) {
      this.logger.warn(`주행거리 알림 실패(${row.vehicleNumber}): ${(e as Error).message}`);
    }
  }

  /**
   * 카비어에서 성사된 계약을 매입 내역으로 한 번에 옮긴다.
   *
   * 차량번호로 이미 매입 관리에 있는 건은 건너뛴다 — 같은 차를 두 번 사오는 일도
   * 있지만(팔았다 되사오는 경우), 일괄 등록을 두 번 눌러 생기는 중복이 훨씬 흔하다.
   * 되사온 건은 매입 등록 화면에서 손으로 넣는 편이 안전하다.
   *
   * 취소된 계약은 넣지 않는다. 성사되지 않은 건은 매입한 차가 아니다.
   *
   * 카비어에 없는 값(고객번호·연식·연료)은 비워둔다 — 사람이 나중에 채운다.
   * 구전은 저쪽이 내려주지만(oldDealerFee) 안 적힌 계약도 있어서 그때는 0으로 들어간다.
   * 지급 방식(현금/3.3%/13.3%)은 저쪽에 없으니 기본값 현금으로 두고 필요하면 고친다.
   */
  async importFromCarvior(employeeId: string, dryRun: boolean) {
    const contracts = (await this.carvior.findContracts()).filter((c) => c.status !== 'CANCELLED');

    const existing = new Set(
      (await this.prisma.purchaseIntake.findMany({ select: { vehicleNumber: true } })).map(
        (r) => r.vehicleNumber,
      ),
    );

    const items: { contract: CarviorContract; plate: string }[] = [];
    const skipped: { vehicleNumber: string; reason: string }[] = [];
    // 카비어 안에서도 같은 차가 여러 계약으로 잡혀 있을 수 있다.
    const seen = new Set<string>();

    for (const c of contracts) {
      const plate = normalizePlate(c.carNumber ?? '');
      if (!isValidPlate(plate)) {
        skipped.push({ vehicleNumber: c.carNumber, reason: '차량번호 형식이 아닙니다' });
      } else if (existing.has(plate)) {
        skipped.push({ vehicleNumber: plate, reason: '이미 매입 관리에 있습니다' });
      } else if (seen.has(plate)) {
        skipped.push({ vehicleNumber: plate, reason: '카비어에 같은 차 계약이 두 건입니다' });
      } else {
        seen.add(plate);
        items.push({ contract: c, plate });
      }
    }

    // 미리보기 — 몇 건이 들어오고 무엇이 빠지는지 먼저 보여준다.
    if (dryRun) {
      return {
        total: contracts.length,
        items: items.map(({ contract, plate }) => ({
          vehicleNumber: plate,
          vehicleName: contract.carModel ?? '',
          customerName: contract.carOwner ?? '',
          source: contract.dealerName ?? '',
          purchaseAmount: (contract.purchasePrice ?? 0) * WON_PER_MANWON,
          brokerFee: (contract.oldDealerFee ?? 0) * WON_PER_MANWON,
          date: formatDateOnly(new Date(contract.createdAt)),
        })),
        skipped,
      };
    }

    let imported = 0;
    for (const { contract, plate } of items) {
      try {
        const created = await this.prisma.purchaseIntake.create({
          data: {
            date: toDateOnly(formatDateOnly(new Date(contract.createdAt))),
            customerPhone: '',
            customerName: (contract.carOwner ?? '').slice(0, 30),
            source: (contract.dealerName ?? '').slice(0, 120),
            inspector: '',
            vehicleName: (contract.carModel ?? '').slice(0, 150),
            // 카비어는 등급을 안 내려준다 — 시세를 조회하면서 사람이 채운다.
            detailModel: '',
            vehicleNumber: plate,
            modelYear: '',
            fuel: '',
            keyCount: contract.keyCount ?? 0,
            mileage: contract.mileage ?? 0,
            note: this.carviorNote(contract),
            reportUrl: (contract.reportUrl ?? '').slice(0, 500),
            purchaseAmount: (contract.purchasePrice ?? 0) * WON_PER_MANWON,
            brokerFee: (contract.oldDealerFee ?? 0) * WON_PER_MANWON,
            employeeId,
          },
        });
        await this.createSettlementDraft(created);
        await this.syncManagedVehicle(plate, contract.carModel ?? '', {
          priceManwon: contract.purchasePrice ?? 0,
          // 카비어는 연료·연식을 안 내려준다 — 차량 관리에서 채운다.
          fuel: '',
          modelYear: '',
          mileage: contract.mileage ?? 0,
          firstRegisteredOn: null,
        });
        imported += 1;
      } catch (e) {
        // 한 건이 막혀도 나머지는 들어가야 한다 — 94건을 한 건 때문에 다시 하게 두지 않는다.
        this.logger.warn(`카비어 매입 등록 실패(${plate}): ${(e as Error).message}`);
        skipped.push({ vehicleNumber: plate, reason: '등록하지 못했습니다' });
      }
    }

    return { imported, skipped };
  }

  /** 카비어에만 있는 값을 특이사항 한 줄로 남긴다 — 매입 대장에 따로 칸이 없다. */
  /**
   * 이미 들어온 매입 건에 검차 리포트 주소를 붙인다.
   *
   * 리포트는 계약이 들어온 뒤에 붙기도 하고, 리포트를 담기 전에 들어온 건도 있다.
   * 차량번호로 맞춰 채운다 — 저쪽이 주소를 안 주는 건은 건드리지 않는다(있던 링크가
   * 사라지면 못 본다).
   */
  async syncReports(): Promise<{ updated: number; withReport: number }> {
    const contracts = await this.carvior.findContracts();
    const byPlate = new Map<string, string>();
    for (const c of contracts) {
      const plate = normalizePlate(c.carNumber ?? '');
      const url = (c.reportUrl ?? '').trim();
      if (plate && url) byPlate.set(plate, url.slice(0, 500));
    }

    const rows = await this.prisma.purchaseIntake.findMany({
      select: { id: true, vehicleNumber: true, reportUrl: true },
    });

    let updated = 0;
    for (const row of rows) {
      const url = byPlate.get(normalizePlate(row.vehicleNumber));
      if (!url || url === row.reportUrl) continue;
      await this.prisma.purchaseIntake.update({ where: { id: row.id }, data: { reportUrl: url } });
      updated += 1;
    }
    return { updated, withReport: byPlate.size };
  }

  private carviorNote(c: CarviorContract): string {
    return [
      '카비어 수출계약',
      c.contractWriter ? `작성자 ${c.contractWriter}` : '',
      c.contractDeposit ? `계약금 ${c.contractDeposit.toLocaleString()}만원` : '',
      c.contractBalance ? `잔금 ${c.contractBalance.toLocaleString()}만원` : '',
    ]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 255);
  }

  /**
   * 입고일 — 조합 전산에 제시를 잡은 날.
   *
   * 조합 전산이 우선이다. 검차자가 8월에 적어 넣었어도 서류를 9월에 받아 조합에 9월로
   * 잡았으면 그 차는 9월 매입이다 — 그래서 그동안 사무장이 매입일을 손으로 고쳐 맞췄다.
   *
   * 제시일자가 곧 그 날짜다(9월 상사 대장 120대와 한 대도 안 틀렸다). 그러니 달을 셀
   * 때는 제시일자로 센다. 아직 제시를 안 잡은 차는 셀 날짜가 그것뿐이라 매입일로 둔다.
   *
   * 매입일은 그대로 남긴다 — 언제 검차했는지는 그것대로 알아야 하는 값이고, 고쳐
   * 덮으면 그 기록이 사라진다.
   */
  private intakeOnOf(date: Date, offerDate: Date | null | undefined): string {
    return formatDateOnly(offerDate ?? date);
  }

  async findAll(params: PurchaseIntakeQueryDto) {
    /*
      달로 거르는 일은 읽어와서 한다.

      제시일자는 다른 표(차량관리)에 있어서 번호를 맞춰 봐야 알 수 있다. 매입 기록이
      사백 줄 남짓이라 다 읽어도 가볍고, 질의를 꼬아 붙이는 것보다 어긋날 일이 적다.
    */
    const where: Prisma.PurchaseIntakeWhereInput = {
      ...(params.q
        ? {
            OR: [
              { customerName: { contains: params.q } },
              { customerPhone: { contains: params.q } },
              { vehicleNumber: { contains: params.q } },
              { vehicleName: { contains: params.q } },
              { detailModel: { contains: params.q } },
              { source: { contains: params.q } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.purchaseIntake.findMany({
      where,
      include: { employee: { select: { id: true, name: true, position: true } } },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    });
    const [registered, sales, offers, soldDates] = await Promise.all([
      this.registeredPlates(),
      this.salePrices(),
      this.offerDates(),
      this.soldDates(),
    ]);

    const from = params.month ? `${params.month}-01` : params.from ?? '';
    const to = params.month
      ? formatDateOnly(new Date(Date.UTC(Number(params.month.slice(0, 4)), Number(params.month.slice(5, 7)), 0)))
      : params.to ?? '';

    /*
      들어온 달과 나간 달을 따로 본다.

      9월을 고르면 '9월에 들어온 차'와 '9월에 나간 차'를 둘 다 봐야 한다. 전에는 들어온
      달로만 잘라서, 9월 출고가 '9월에 들어와서 팔린 차'(22대)로 나왔다 — 9월에 나간
      차는 99대인데 그 대부분이 그 전에 들어온 차라 아예 안 보였다.

      그래서 들어온 날이든 나간 날이든 그 달에 걸리면 담아 보낸다. 어느 쪽으로 걸렸는지는
      화면이 두 날짜를 보고 가른다.
    */
    return rows
      .map((r) => {
        const plate = normalizePlate(r.vehicleNumber);
        return {
          row: r,
          on: this.intakeOnOf(r.date, offers.get(plate)),
          soldOn: formatDateOnlyOrNull(soldDates.get(plate) ?? null),
        };
      })
      .filter(({ on, soldOn }) => {
        const inRange = (day: string | null) => !!day && (!from || day >= from) && (!to || day <= to);
        return (!from && !to) || inRange(on) || inRange(soldOn);
      })
      .sort((a, b) => b.on.localeCompare(a.on))
      .map(({ row, on, soldOn }) => ({ ...this.toView(row, registered, sales), intakeOn: on, soldOn }));
  }

  /** 차량번호별 제시일자 — 조합에 제시를 잡은 날이다(번호에 공백이 섞여 있어 걷어내 맞춘다) */
  private async offerDates(): Promise<Map<string, Date | null>> {
    const rows = await this.prisma.managedVehicle.findMany({ select: { vehicleNumber: true, offerDate: true } });
    return new Map(rows.map((v) => [normalizePlate(v.vehicleNumber), v.offerDate]));
  }

  /**
   * 차량번호별 매도일자 — 차가 실제로 나간 날.
   *
   * 나간 것을 정산의 판매가로 가리던 때가 있었는데, 판매가는 한참 뒤에 적힌다(9월 매도
   * 아흔아홉 대 중 예순 대가 아직 비어 있었다). 나갔는지는 차량관리가 원본이다.
   */
  private async soldDates(): Promise<Map<string, Date | null>> {
    const rows = await this.prisma.managedVehicle.findMany({
      where: { soldDate: { not: null } },
      select: { vehicleNumber: true, soldDate: true },
    });
    return new Map(rows.map((v) => [normalizePlate(v.vehicleNumber), v.soldDate]));
  }

  /**
   * 같은 차가 이미 들어와 있는가.
   *
   * 한 차를 두 사람이 각자 적어 넣는 일이 잦다 — 차명을 한글로 적은 줄과 영문으로 적은
   * 줄이 따로 생긴다. 그러면 매입 대수가 실제보다 많아 보이고, 상사 대장과 맞춰볼 때
   * 그 차이를 사람이 하나씩 찾아내야 한다(9월에만 스물네 대가 그랬다).
   *
   * 되사오는 차가 있으므로 아주 막지는 않는다. 가까운 날짜(석 달)에 같은 번호가 있으면
   * 멈춰 세우고, 정말 다시 사온 것이면 '다시 매입'으로 넘어간다.
   */
  private async findRecentSame(vehicleNumber: string, within = 90) {
    const from = new Date(Date.now() - within * 24 * 60 * 60 * 1000);
    return this.prisma.purchaseIntake.findFirst({
      where: { vehicleNumber, date: { gte: toDateOnly(formatDateOnly(from)) } },
      orderBy: { date: 'desc' },
      select: { id: true, date: true, vehicleName: true, employee: { select: { name: true } } },
    });
  }

  /**
   * 정산에만 있고 매입 등록이 없는 차 — 정산에서 끌어와 매입 줄을 만든다.
   *
   * 정산은 돈이 걸려 있어 다들 꼬박꼬박 적는다. 매입 등록은 안 적어도 당장 아쉬운 사람이
   * 없어서 빠진다 — 9월 매도 아흔아홉 대 중 쉰한 대가 그랬다. 그런데 재고일수도,
   * 상품화 일정도, 장기재고 알림도 전부 매입 등록에서 시작한다. 없으면 그 차는 매입
   * 관리에 아예 안 뜬다.
   *
   * 정산에 적힌 것만 옮긴다 — 차명·매입가·구전·담당자. 고객이름·매입처·실차 확인자는
   * 정산에 없는 값이라 비워 두고, 특이사항에 끌어왔다고 적어 둔다. 지어내는 것보다
   * 비워 두고 누가 채우게 하는 쪽이 낫다.
   *
   * 제시일자가 있는 차만 끌어온다.
   *
   * 한때 제시일자가 없으면 정산일로 대신했다. 그랬더니 9월 매입이 120대에서 130대가
   * 됐다 — 제시일자가 없는 열 대가 정산일을 따라 9월에 앉았는데, 그 차들은 조합 전산에
   * 안 올라가 상사 대장 120대에도 없는 차다. 겨우 맞춰 놓은 숫자가 하루아침에 틀어졌다.
   *
   * 매입 관리가 달을 가르는 기준이 제시일자다. 그 날짜가 없는 차는 아직 어느 달 것인지
   * 정해지지 않은 차지, 정산일로 때려 맞출 차가 아니다. 날짜를 지어내면 그 차가 어느
   * 달에 앉았는지 아무도 모르게 된다 — 제시일자를 적고 다시 누르면 그때 끌어온다.
   */
  private async pullable() {
    const [setts, intakes, vehicles] = await Promise.all([
      this.prisma.purchaseSettlement.findMany({
        where: { purchasePrice: { gt: 0 } },
        select: {
          vehicleNumber: true,
          vehicleName: true,
          purchasePrice: true,
          brokerFee: true,
          date: true,
          employeeId: true,
          employee: { select: { name: true } },
        },
        orderBy: { date: 'asc' },
      }),
      this.prisma.purchaseIntake.findMany({ select: { vehicleNumber: true } }),
      this.prisma.managedVehicle.findMany({
        where: { offerDate: { not: null } },
        select: { vehicleNumber: true, offerDate: true, modelYear: true, mileage: true, fuel: true },
      }),
    ]);

    const have = new Set(intakes.map((r) => normalizePlate(r.vehicleNumber)));
    const cars = new Map(vehicles.map((v) => [normalizePlate(v.vehicleNumber), v]));

    // 같은 차에 정산이 둘인 경우가 있다(수출로 한 번, 판매로 한 번). 늦은 쪽이 맞다 —
    // 오래된 것부터 넣어 뒤엣것이 덮어쓰게 둔다.
    const picked = new Map<string, (typeof setts)[number]>();
    for (const s of setts) {
      const plate = normalizePlate(s.vehicleNumber);
      // 제시일자가 없는 차는 건너뛴다 — 입고한 달을 지어낼 수 없다
      if (!plate || have.has(plate) || !cars.has(plate)) continue;
      picked.set(plate, s);
    }

    return [...picked.entries()].map(([plate, s]) => {
      const car = cars.get(plate);
      return {
        plate,
        vehicleName: (s.vehicleName ?? '').trim(),
        date: car?.offerDate ?? s.date,
        purchaseAmount: s.purchasePrice,
        brokerFee: s.brokerFee ?? 0,
        employeeId: s.employeeId,
        employeeName: s.employee?.name ?? '',
        modelYear: car?.modelYear ?? '',
        mileage: car?.mileage ?? 0,
        fuel: car?.fuel ?? '',
      };
    });
  }

  /**
   * 끌어올 수 있는 차 — 만들기 전에 무엇이 들어오는지 먼저 본다.
   *
   * 제시일자가 없어 못 끌어오는 차도 같이 센다. 그냥 빼 버리면 "정산에 있는데 왜 안
   * 뜨지"가 되고, 제시일자를 적으면 된다는 걸 아무도 모른다.
   */
  async findPullable() {
    const [rows, blocked] = await Promise.all([this.pullable(), this.pullBlocked()]);
    return {
      rows: rows
        .map((r) => ({
          vehicleNumber: r.plate,
          vehicleName: r.vehicleName,
          date: formatDateOnly(r.date),
          purchaseAmount: r.purchaseAmount,
          brokerFee: r.brokerFee,
          employeeName: r.employeeName,
        }))
        .sort((a, b) => b.date.localeCompare(a.date)),
      blocked,
    };
  }

  /** 정산에는 있는데 제시일자가 없어 못 끌어오는 차 */
  private async pullBlocked() {
    const [setts, intakes, cars] = await Promise.all([
      this.prisma.purchaseSettlement.findMany({
        where: { purchasePrice: { gt: 0 } },
        select: { vehicleNumber: true, vehicleName: true },
      }),
      this.prisma.purchaseIntake.findMany({ select: { vehicleNumber: true } }),
      this.prisma.managedVehicle.findMany({
        where: { offerDate: { not: null } },
        select: { vehicleNumber: true },
      }),
    ]);

    const have = new Set(intakes.map((r) => normalizePlate(r.vehicleNumber)));
    const dated = new Set(cars.map((v) => normalizePlate(v.vehicleNumber)));
    const out = new Map<string, string>();
    for (const s of setts) {
      const plate = normalizePlate(s.vehicleNumber);
      if (!plate || have.has(plate) || dated.has(plate)) continue;
      out.set(plate, (s.vehicleName ?? '').trim());
    }
    return [...out.entries()].map(([vehicleNumber, vehicleName]) => ({ vehicleNumber, vehicleName }));
  }

  /**
   * 끌어와서 매입 줄을 만든다.
   *
   * 정산 줄은 이미 있으니 새로 만들지 않는다 — 만들면 한 차에 정산이 둘이 된다.
   * 차량관리에는 차명만 채워 넣는다(값·연식·주행거리는 건드리지 않는다). 매도일자만
   * 적으려고 만든 줄이라 차명이 비어 있는 차가 많은데, 그건 채워 주는 게 맞다.
   */
  async pullFromSettlements(user: AuthUser) {
    const rows = await this.pullable();
    if (rows.length === 0) return { made: 0, rows: [] as string[] };

    const made: string[] = [];
    for (const r of rows) {
      try {
        await this.prisma.purchaseIntake.create({
          data: {
            date: toDateOnly(formatDateOnly(r.date)),
            // 정산에 없는 값이다 — 비워 두고 사람이 채우게 한다
            customerName: '',
            customerPhone: '',
            vehicleName: r.vehicleName || r.plate,
            vehicleNumber: r.plate,
            modelYear: r.modelYear,
            mileage: r.mileage,
            fuel: r.fuel,
            purchaseAmount: r.purchaseAmount,
            brokerFee: r.brokerFee,
            // 정산에 없는 값은 비워 둔다. 지어내면 누가 채워야 하는지가 사라진다.
            note: '정산에서 끌어옴 — 고객·매입처·검차일 확인 필요',
            employeeId: r.employeeId || user.id,
          },
        });
        if (r.vehicleName) await this.syncManagedVehicle(r.plate, r.vehicleName);
        made.push(r.plate);
      } catch (e) {
        this.logger.warn(`매입 줄 만들기 실패(${r.plate}): ${(e as Error).message}`);
      }
    }

    this.logger.log(`정산에서 매입 줄 ${made.length}대를 끌어왔습니다.`);
    return { made: made.length, rows: made };
  }

  /** 차량번호를 치는 동안 먼저 알려 준다 — 저장을 누르고 나서 막히면 적은 게 날아간다 */
  async checkDuplicate(vehicleNumber: string) {
    const plate = normalizePlate(vehicleNumber);
    const found = await this.findRecentSame(plate);
    if (!found) return { duplicate: false };
    // 안 판 차면 [다시 매입]도 막힌다 — 저장을 누르고 나서 알면 적은 게 날아간다
    const car = await this.prisma.managedVehicle.findUnique({
      where: { vehicleNumber: plate },
      select: { soldDate: true },
    });
    return {
      duplicate: true,
      date: formatDateOnly(found.date),
      vehicleName: found.vehicleName,
      who: found.employee?.name ?? '',
      blocked: !car?.soldDate,
      soldDate: formatDateOnlyOrNull(car?.soldDate ?? null),
    };
  }

  async create(user: AuthUser, dto: CreatePurchaseIntakeDto) {
    const vehicleNumber = normalizePlate(dto.vehicleNumber);

    /*
      같은 차를 두 번 넣는 걸 막는다.

      [다시 매입]으로 넘어갈 수 있게 두었더니 그 길로 마흔세 대가 두 줄이 됐다. 8월 매입을
      손으로 되채우면서 이미 들어와 있는 줄을 못 보고 다시 적은 것이다. 정산 줄까지 둘씩
      생겨서 매입 대수도 정산 대수도 같이 틀어졌다.

      그래서 '아직 안 판 차'는 아예 못 넘어가게 한다. 되사온 차는 반드시 먼저 나간 차다 —
      매도일자가 적혀 있으면 그때는 [다시 매입]으로 넘어간다. 안 판 차를 또 사올 수는 없다.
    */
    const same = await this.findRecentSame(vehicleNumber);
    if (same) {
      const car = await this.prisma.managedVehicle.findUnique({
        where: { vehicleNumber },
        select: { soldDate: true },
      });
      const who = `${formatDateOnly(same.date)} ${same.employee?.name ?? ''} 등록 (${same.vehicleName})`;
      if (!car?.soldDate) {
        throw new BadRequestException(
          `이미 등록된 차입니다 — ${who}. 아직 안 나간 차라 다시 등록할 수 없습니다. ` +
            '고칠 것이 있으면 그 줄을 열어 고쳐 주세요. 정말 되사온 차라면 먼저 차량 관리에 매도일자를 적어 주세요.',
        );
      }
      if (!dto.allowDuplicate) {
        throw new BadRequestException(
          `이미 등록된 차입니다 — ${who}. ` +
            `${formatDateOnly(car.soldDate)} 에 나간 기록이 있으니, 되사온 차라면 [다시 매입]으로 등록해 주세요.`,
        );
      }
    }

    const row = await this.prisma.purchaseIntake.create({
      data: {
        date: toDateOnly(dto.date || todayKst()),
        customerPhone: dto.customerPhone?.trim() ?? '',
        customerName: dto.customerName?.trim() ?? '',
        source: dto.source?.trim() ?? '',
        inspector: dto.inspector?.trim() ?? '',
        vehicleName: dto.vehicleName.trim(),
        detailModel: dto.detailModel?.trim() ?? '',
        vehicleNumber,
        modelYear: dto.modelYear?.trim() ?? '',
        firstRegisteredOn: toDateOnlyOrNull(dto.firstRegisteredOn),
        fuel: dto.fuel?.trim() ?? '',
        keyCount: dto.keyCount ?? 0,
        mileage: dto.mileage ?? 0,
        checkedMileage: dto.checkedMileage ?? 0,
        checkedItems: dto.checkedItems?.trim() ?? '',
        panelCount: dto.panelCount ?? 0,
        dentCount: dto.dentCount ?? 0,
        dentLargeCount: dto.dentLargeCount ?? 0,
        wheelCount: dto.wheelCount ?? 0,
        fuelLevel: dto.fuelLevel?.trim() ?? '',
        reportUrl: dto.reportUrl?.trim() ?? '',
        prepVendor: dto.prepVendor?.trim() ?? '',
        imported: dto.imported ?? false,
        note: dto.note?.trim() ?? '',
        purchaseAmount: dto.purchaseAmount ?? 0,
        brokerFee: dto.brokerFee ?? 0,
        brokerFeeType: dto.brokerFeeType ?? BrokerFeeType.CASH,
        employeeId: user.id,
      },
      include: { employee: { select: { id: true, name: true, position: true } } },
    });

    await this.createSettlementDraft(row);
    await this.syncManagedVehicle(vehicleNumber, dto.vehicleName, {
      priceManwon: Math.round((dto.purchaseAmount ?? 0) / WON_PER_MANWON),
      fuel: dto.fuel?.trim() ?? '',
      modelYear: dto.modelYear?.trim() ?? '',
      // 실차 확인한 값이 있으면 그게 맞다.
      mileage: dto.checkedMileage || dto.mileage || 0,
      firstRegisteredOn: toDateOnlyOrNull(dto.firstRegisteredOn),
      prepared: dto.prepared,
    });
    await this.alertMileageGap(row);
    this.announcePurchase(row);
    // 방금 올린 차의 상품화·등록 여부를 같이 담아 준다 — 안 담으면 새로고침해야 보인다
    return this.toView(row, await this.plateState(row.vehicleNumber));
  }

  /**
   * 매입방에 쪽지를 띄운다.
   *
   * 지금은 사오는 사람이 카톡에 손으로 친다. 열일곱 줄짜리라 한 줄은 꼭 빠지고, 빠진
   * 줄이 하필 차키 갯수나 고객번호면 나중에 그걸 물어보러 다시 전화를 돈다.
   *
   * 공지방이 아니라 매입방으로 간다 — 실매입금액과 구전이 들어서, 전 직원이 보는
   * 자리에 올릴 값이 아니다.
   *
   * 기다리지 않는다. 쪽지가 안 가도 매입은 들어간 뒤다.
   */
  /** 그 줄로 만든 쪽지 글 — 고치기 전후를 견주려고 따로 뺀다 */
  private purchaseText(row: PurchaseCardRow): string {
    return purchaseCardText({
      source: row.source,
      date: row.date,
      inspector: row.inspector,
      vehicleName: row.vehicleName,
      detailModel: row.detailModel,
      vehicleNumber: row.vehicleNumber,
      modelYear: row.modelYear,
      fuel: row.fuel,
      note: row.note,
      // 실차를 보고 다시 적은 값이 있으면 그게 맞다
      mileage: row.checkedMileage || row.mileage,
      purchaseAmount: row.purchaseAmount,
      brokerFee: row.brokerFee,
      keyCount: row.keyCount,
      customerPhone: row.customerPhone,
      customerName: row.customerName,
      employeeName: row.employee?.name ?? '',
    });
  }

  private announcePurchase(row: PurchaseCardRow): void {
    this.telegram.notifyPurchase(this.purchaseText(row), row.vehicleNumber);
  }

  /**
   * 다시 올린다 — 손으로 누르는 자리.
   *
   * 등록할 때 올라가는 쪽지에는 빈 줄이 많다. 실차 확인자·특이사항·주행거리는 검차가
   * 끝나야 채워지는 값이라, 그때 다시 한 번 올려야 방에 제대로 된 쪽지가 남는다.
   */
  async repost(id: string): Promise<{ sent: boolean }> {
    const row = await this.prisma.purchaseIntake.findUnique({
      where: { id },
      include: { employee: { select: { name: true } } },
    });
    if (!row) throw new NotFoundException('매입 내역을 찾을 수 없습니다.');
    this.announcePurchase(row);
    return { sent: true };
  }

  async update(id: string, dto: UpdatePurchaseIntakeDto) {
    await this.assertExists(id);
    /* 고치기 전 쪽지 — 고친 뒤와 견줘서 달라졌을 때만 다시 올린다 */
    const beforeRow = await this.prisma.purchaseIntake.findUnique({
      where: { id },
      include: { employee: { select: { name: true } } },
    });
    const beforeCard = beforeRow ? this.purchaseText(beforeRow) : null;
    const before = await this.prisma.purchaseIntake.findUnique({
      where: { id },
      select: { checkedMileage: true, inspector: true, checkedItems: true, panelCount: true, dentCount: true, wheelCount: true },
    });
    const vehicleNumber = dto.vehicleNumber !== undefined ? normalizePlate(dto.vehicleNumber) : undefined;

    const row = await this.prisma.purchaseIntake.update({
      where: { id },
      data: {
        ...(dto.date !== undefined ? { date: toDateOnly(dto.date) } : {}),
        customerPhone: dto.customerPhone?.trim(),
        customerName: dto.customerName?.trim(),
        source: dto.source?.trim(),
        inspector: dto.inspector?.trim(),
        vehicleName: dto.vehicleName?.trim(),
        detailModel: dto.detailModel?.trim(),
        ...(vehicleNumber !== undefined ? { vehicleNumber } : {}),
        modelYear: dto.modelYear?.trim(),
        ...(dto.firstRegisteredOn !== undefined
          ? { firstRegisteredOn: toDateOnlyOrNull(dto.firstRegisteredOn) }
          : {}),
        fuel: dto.fuel?.trim(),
        keyCount: dto.keyCount,
        mileage: dto.mileage,
        checkedMileage: dto.checkedMileage,
        checkedItems: dto.checkedItems?.trim(),
        panelCount: dto.panelCount,
        dentCount: dto.dentCount,
        dentLargeCount: dto.dentLargeCount,
        wheelCount: dto.wheelCount,
        fuelLevel: dto.fuelLevel?.trim(),
        reportUrl: dto.reportUrl?.trim(),
        prepVendor: dto.prepVendor?.trim(),
        imported: dto.imported,
        note: dto.note?.trim(),
        purchaseAmount: dto.purchaseAmount,
        brokerFee: dto.brokerFee,
        brokerFeeType: dto.brokerFeeType,
      },
      include: { employee: { select: { id: true, name: true, position: true } } },
    });

    // 차량번호나 차명을 고쳤으면 차량관리 쪽도 따라가게 한다.
    // 차량 관리가 이 값들을 보고 배치·제시 가능 여부를 가린다 — 하나라도 바뀌면 따라가야 한다.
    const affectsVehicle = [
      vehicleNumber,
      dto.vehicleName,
      dto.purchaseAmount,
      dto.fuel,
      dto.modelYear,
      dto.mileage,
      dto.checkedMileage,
      dto.firstRegisteredOn,
      dto.prepared,
    ].some((v) => v !== undefined);

    if (affectsVehicle) {
      await this.syncManagedVehicle(row.vehicleNumber, row.vehicleName, {
        priceManwon: Math.round(row.purchaseAmount / WON_PER_MANWON),
        fuel: row.fuel,
        modelYear: row.modelYear,
        mileage: row.checkedMileage || row.mileage,
        firstRegisteredOn: row.firstRegisteredOn,
        prepared: dto.prepared,
      });
    }

    // 검차자를 이번에 적었으면 정산도 그 사람 앞으로 넘긴다.
    // 카비어에서 자동으로 들어온 건은 검차자가 비어 있고, 실차를 본 사람이 나중에 적는다.
    if (dto.inspector !== undefined && row.inspector !== before?.inspector) {
      await this.moveSettlementOwner(row);
    }

    // 확인 주행거리를 이번에 적었을 때만 알린다 — 다른 칸을 고칠 때마다 또 울리면 안 된다.
    if (dto.checkedMileage !== undefined && dto.checkedMileage !== before?.checkedMileage) {
      await this.alertMileageGap(row);
    }

    this.announceInspected(before, row);

    /*
      쪽지 내용이 달라졌으면 매입방에 다시 올린다.

      등록할 때 나가는 쪽지에는 빈 줄이 많다 — 실차 확인자·특이사항·주행거리는 검차가
      끝나야 채워지는 값이라, 그때 다시 올려야 방에 제대로 된 쪽지가 남는다.

      어느 칸을 고쳤는지로 가리지 않는다. 가릴 칸을 손으로 적어 두면 칸이 늘 때마다
      한 군데는 꼭 빠지고, 빠진 칸을 고친 사람은 "왜 안 올라가냐"가 된다 — 쪽지를
      만들어 보고 글자가 달라졌을 때만 보낸다. 안 달라지면 조용하다.
    */
    if (beforeCard && this.purchaseText(row) !== beforeCard) this.announcePurchase(row);

    return this.toView(row, await this.plateState(row.vehicleNumber));
  }

  /**
   * 실차 검차를 마쳤다고 알린다.
   *
   * 검차가 끝나야 판금집에 넘길 수 있고, 판금이 끝나야 상품화가 켜진다. 검차한 사람과
   * 발주하는 사람이 달라서, 지금은 끝난 걸 알리려고 다시 전화를 한다.
   *
   * 처음 적을 때만 보낸다. 이 자리는 매입 내용을 고칠 때마다 도는데, 이미 검차한 건까지
   * 다시 알리면 같은 말이 하루에도 몇 번씩 뜬다.
   */
  private announceInspected(
    before: { checkedItems: string | null; panelCount: number; dentCount: number; wheelCount: number } | null,
    row: { vehicleNumber: string; vehicleName: string; checkedItems: string | null; panelCount: number; dentCount: number; wheelCount: number },
  ): void {
    const filled = (v: { checkedItems: string | null; panelCount: number; dentCount: number; wheelCount: number } | null) =>
      !!v && (!!(v.checkedItems ?? '').trim() || v.panelCount > 0 || v.dentCount > 0 || v.wheelCount > 0);
    if (filled(before) || !filled(row)) return;

    // 센 개수가 곧 판금집에 넘길 내용이다 — 숫자를 같이 적어야 보고 바로 움직인다
    const counts = [
      row.panelCount > 0 ? `판 ${row.panelCount}` : '',
      row.dentCount > 0 ? `덴트 ${row.dentCount}` : '',
      row.wheelCount > 0 ? `휠 ${row.wheelCount}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    this.telegram.notify(
      [
        '🔍 <b>실차 검차 완료</b>',
        `<b>${row.vehicleNumber}</b> ${row.vehicleName}`,
        counts || '이상 없음',
        '',
        '➡️ 다음: 판금집 발주 · 상품화',
      ].join('\n'),
    );
  }

  /**
   * 매입 기록은 지워도 차량관리의 차는 남긴다.
   * 이미 주유·주차 이력이 붙어 있을 수 있고, 잘못 적은 매입 건 하나 때문에
   * 실제로 마당에 있는 차가 목록에서 사라지면 곤란하다.
   */
  async remove(id: string) {
    await this.assertExists(id);
    await this.prisma.purchaseIntake.delete({ where: { id } });
  }

  /**
   * 매입한 차를 차량관리 탭에 띄운다.
   *
   * 이미 있는 차량번호면 차명만 맞춰준다(같은 차를 두 번 매입하는 경우가 있다 —
   * 팔았다가 되사오는 것도 같은 번호로 들어온다).
   *
   * 실패해도 매입 기록은 그대로 둔다 — 차량번호 형식이 특이해서 등록이 안 되더라도
   * 매입 내역 자체를 못 남기는 게 더 큰 문제다. 대신 로그로 남겨 나중에 손으로 넣게 한다.
   */
  private async syncManagedVehicle(
    vehicleNumber: string,
    vehicleName: string,
    policy?: {
      priceManwon: number;
      fuel: string;
      modelYear: string;
      mileage: number;
      firstRegisteredOn: Date | null;
      /** 안 주면 건드리지 않는다 — 다른 칸을 고쳤다고 상품화가 꺼지면 안 된다 */
      prepared?: boolean;
    },
  ): Promise<void> {
    if (!isValidPlate(vehicleNumber)) {
      this.logger.warn(`차량관리 등록 건너뜀 — 차량번호 형식이 규칙과 다릅니다: ${vehicleNumber}`);
      return;
    }

    try {
      // 어디에 세울지는 값·차종·연료로 갈린다. 매입할 때 이미 아는 값이라 그때 같이 넣어둔다 —
      // 나중에 사람이 백 대를 하나씩 채우게 하지 않는다. 차종은 차명으로 짐작하고 틀리면 고친다.
      const model = vehicleName.trim();
      const derived = {
        vehicleModel: model,
        bodyType: inferBodyType(model),
        ...(policy
          ? {
              priceManwon: policy.priceManwon,
              fuel: policy.fuel,
              // 제시 가능 여부(10년 이내·20만km 미만)를 가리는 값이라 같이 채운다.
              modelYear: policy.modelYear,
              mileage: policy.mileage,
              firstRegisteredOn: policy.firstRegisteredOn,
              ...(policy.prepared !== undefined ? { prepared: policy.prepared } : {}),
            }
          : {}),
      };

      /*
        상품화가 켜졌는지 보고 공지방에 알린다.

        상품화는 차량관리가 아니라 여기(매입 관리 실차 검차)에서 켜진다. 차량관리 쪽에만
        알림을 달아 뒀더니 아무것도 안 떴다 — 실제로 켜는 자리에 달아야 한다.

        켜질 때만 알린다. 매입 내용을 고칠 때마다 이 함수가 도는데, 이미 켜진 차까지
        다시 알리면 같은 말이 하루에도 몇 번씩 뜬다.
      */
      const before = await this.prisma.managedVehicle.findUnique({
        where: { vehicleNumber },
        select: { prepared: true },
      });

      await this.prisma.managedVehicle.upsert({
        where: { vehicleNumber },
        create: { vehicleNumber, plateTail: plateTailOf(vehicleNumber), ...derived },
        update: derived,
      });

      if (policy?.prepared === true && before?.prepared !== true) {
        this.telegram.notify(
          [`✨ <b>상품화 완료</b>`, `<b>${vehicleNumber}</b> ${model}`, '', '➡️ 다음: 캐피탈에 제시'].join('\n'),
        );
      }
    } catch (e) {
      this.logger.warn(`차량관리 등록 실패(${vehicleNumber}): ${(e as Error).message}`);
    }
  }

  /**
   * 차량번호로 그 차의 검차 값만 — 없으면 null.
   *
   * 뒤 4자리만 적어도 찾는다. 정산에서는 '3368'처럼 뒤만 치는 일이 많은데, 전체가
   * 맞아떨어질 때만 찾으면 값이 있는데도 안 올라온 것처럼 보인다.
   */
  async checkOf(plate: string) {
    const vehicleNumber = normalizePlate(plate);
    if (!vehicleNumber) return null;

    const tail = /^\d{4}$/.test(vehicleNumber);
    // 같은 차를 두 번 매입했으면 마지막 것이 지금 들고 있는 차다
    return this.prisma.purchaseIntake.findFirst({
      where: tail ? { vehicleNumber: { endsWith: vehicleNumber } } : { vehicleNumber },
      orderBy: { date: 'desc' },
      select: {
        panelCount: true,
        dentCount: true,
        dentLargeCount: true,
        wheelCount: true,
        prepVendor: true,
        imported: true,
      },
    });
  }

  private async assertExists(id: string) {
    const found = await this.prisma.purchaseIntake.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw new NotFoundException('매입 내역을 찾을 수 없습니다.');
  }

  /** 총 매입금액은 저장하지 않고 여기서 더한다(계산식이 바뀌어도 과거 데이터가 안 꼬이게). */
  private toView<
    T extends {
      date: Date;
      firstRegisteredOn: Date | null;
      purchaseAmount: number;
      brokerFee: number;
      vehicleNumber?: string;
    },
  >(row: T, registeredPlates?: { all: Set<string>; prepared: Set<string> }, salePrices?: Map<string, number>) {
    return {
      ...row,
      date: formatDateOnly(row.date),
      firstRegisteredOn: formatDateOnlyOrNull(row.firstRegisteredOn),
      totalAmount: row.purchaseAmount + row.brokerFee,
      /**
       * 차량 관리에 올라가 있는가.
       *
       * 매입을 적으면 차량 관리에도 같이 올라가는데, 차량번호 형식이 다르거나 저장이
       * 막히면 조용히 건너뛴다. 그러면 재고 금융 제시 대상에 안 뜨는데 왜인지 알 길이 없다.
       * 목록에서 바로 보이게 한다. 목록을 안 거쳐 들어온 경우에는 알 수 없어 true 로 둔다 —
       * 모르면서 '미등록'이라고 겁주지 않는다.
       */
      registered: registeredPlates
        ? registeredPlates.all.has(normalizePlate(row.vehicleNumber ?? ''))
        : true,
      /** 상품화됐는가 — 차량 관리 쪽 값이다. 한 건만 볼 때는 알 수 없어 false 로 둔다. */
      prepared: registeredPlates
        ? registeredPlates.prepared.has(normalizePlate(row.vehicleNumber ?? ''))
        : false,
      /**
       * 이 차가 얼마에 팔렸는가(원). 아직 안 팔았으면 0.
       *
       * 매입 정산에 적은 차량판매가를 차량번호로 맞춰 온다. 부가세는 매입만으로는 안 나오고
       * 매출이 있어야 맞춰볼 수 있어서 여기까지 끌어온다.
       */
      salePrice: salePrices?.get(normalizePlate(row.vehicleNumber ?? '')) ?? 0,
    };
  }

  /**
   * 매입 정산에 빈 줄을 만들어 둔다.
   *
   * 매입하면 언젠가는 정산한다. 그런데 지금까지는 계약팀이 매입 관리를 보고 차량번호·
   * 차명·매입가·구전을 정산에 다시 쳐야 했다 — 이미 적혀 있는 값을 옮겨 적는 일이다.
   *
   * 상품화 비용과 판매가는 비워둔다. 그건 나중에 생기는 값이라 매입 시점에는 알 수 없다.
   * 계약팀이 그 빈칸을 채우면 정산이 된다.
   *
   * 같은 차를 두 번 매입해도 각각 한 줄씩 만든다 — 팔았다 되사온 건 다른 거래다.
   * 대신 같은 매입 건으로 두 번 만들지는 않는다(차량번호 + 매입일로 가른다).
   *
   * 실패해도 매입 기록은 그대로 둔다 — 정산 줄 하나 때문에 매입을 못 남기면 안 된다.
   * 빠진 건은 정산 화면에서 다시 만들 수 있다.
   */
  /**
   * 정산 담당자 — 실차를 본 사람이다.
   *
   * 실차 검차자 칸에 이름을 적으면 그 사람 앞으로 정산이 간다. 차를 직접 보고
   * 차키까지 세어 적은 사람이 그 차를 아는 사람이라, 빈칸을 채울 사람도 그 사람이다.
   * 매입을 화면에 옮겨 적기만 한 사람이 아니다.
   *
   * 검차자 칸에는 '검차업체(예나)' 처럼 회사 이름이 섞여 들어온다. 이름이 들어 있는지만
   * 본다. 긴 이름부터 봐야 '최수민'이 '수민'보다 먼저 맞는다.
   * 못 찾으면 적은 사람 앞으로 둔다 — 담당자가 비면 목록에서 걸러지지도 않는다.
   *
   * 상담(알선)은 건드리지 않는다. 상담은 받은 사람이 끝까지 끌고 가는 일이다.
   */
  private async settlementOwner(inspector: string, fallback: string): Promise<string> {
    const name = inspector.trim();
    if (!name) return fallback;

    const employees = await this.prisma.employee.findMany({
      where: { active: true },
      select: { id: true, name: true },
    });
    const found = [...employees]
      .sort((a, b) => b.name.length - a.name.length)
      .find((e) => e.name.length > 1 && name.includes(e.name));

    return found?.id ?? fallback;
  }

  /**
   * 검차자가 바뀌면 그 차의 정산 담당자도 옮긴다.
   *
   * 승인이 찍힌 정산은 건드리지 않는다 — 결재한 뒤에 담당자가 저절로 바뀌면
   * 누구 걸 보고 찍었는지가 남지 않는다.
   */
  private async moveSettlementOwner(row: {
    vehicleNumber: string;
    date: Date;
    inspector: string;
    employeeId: string;
  }): Promise<void> {
    try {
      const owner = await this.settlementOwner(row.inspector, row.employeeId);
      const { count } = await this.prisma.purchaseSettlement.updateMany({
        where: { vehicleNumber: row.vehicleNumber, date: row.date, chiefApprovedAt: null },
        data: { employeeId: owner },
      });
      if (count > 0) this.logger.log(`${row.vehicleNumber} 정산 담당자를 검차자 앞으로 옮겼습니다.`);
    } catch (e) {
      // 못 옮겨도 매입 수정은 그대로 저장된다 — 정산에서 담당자를 고치면 된다.
      this.logger.warn(`정산 담당자를 못 옮겼습니다(${row.vehicleNumber}): ${(e as Error).message}`);
    }
  }

  private async createSettlementDraft(row: {
    vehicleNumber: string;
    vehicleName: string;
    date: Date;
    purchaseAmount: number;
    brokerFee: number;
    brokerFeeType: BrokerFeeType;
    inspector: string;
    employeeId: string;
  }): Promise<void> {
    try {
      const exists = await this.prisma.purchaseSettlement.findFirst({
        where: { vehicleNumber: row.vehicleNumber, date: row.date },
        select: { id: true },
      });
      if (exists) return;

      await this.prisma.purchaseSettlement.create({
        data: {
          date: row.date,
          vehicleName: row.vehicleName,
          vehicleNumber: row.vehicleNumber,
          purchasePrice: row.purchaseAmount,
          // 이전비는 매입가로 정해진다(상사 이전비 + 추가이전비) — 사람이 다시 적을 값이 아니다.
          transferFee: transferFeeOf(row.purchaseAmount),
          brokerFee: row.brokerFee,
          brokerFeePayout: BROKER_FEE_PAYOUT[row.brokerFeeType],
          // 상품화가 아직 안 끝나서 총비용을 모른다. 0 으로 두면 '매입가만큼 정산'으로
          // 잘못 굳으므로 계약팀이 채운 다음에 내게 한다.
          settlementAmount: 0,
          employeeId: await this.settlementOwner(row.inspector, row.employeeId),
          memo: '',
        },
      });
    } catch (e) {
      this.logger.warn(`매입 정산 줄을 만들지 못했습니다(${row.vehicleNumber}): ${(e as Error).message}`);
    }
  }

  /**
   * 매입한 차 중 정산 줄이 아직 없는 것 — 화면에서 만들어 채운다.
   *
   * 달로 가리지 않고 전부 올린다. 한때 9월치만 올렸는데, 그러면 7·8월에 사온 차의
   * 정산 줄이 아예 안 생겨서 알선 정산에 적어둔 판매금액이 갈 데가 없어졌다.
   * 지난 달 것을 안 보고 싶으면 화면에서 달을 골라 거른다.
   */
  async findSettlementDrafts() {
    const [intakes, settlements] = await Promise.all([
      this.prisma.purchaseIntake.findMany({
        select: {
          id: true,
          vehicleNumber: true,
          vehicleName: true,
          date: true,
          purchaseAmount: true,
          brokerFee: true,
          employee: { select: { name: true } },
        },
        orderBy: { date: 'desc' },
      }),
      this.prisma.purchaseSettlement.findMany({ select: { vehicleNumber: true, date: true } }),
    ]);

    const made = new Set(
      settlements.map((s) => `${normalizePlate(s.vehicleNumber)}|${formatDateOnly(s.date)}`),
    );

    return intakes
      .filter((i) => !made.has(`${normalizePlate(i.vehicleNumber)}|${formatDateOnly(i.date)}`))
      .map((i) => ({
        intakeId: i.id,
        vehicleNumber: i.vehicleNumber,
        vehicleName: i.vehicleName,
        date: formatDateOnly(i.date),
        totalAmount: i.purchaseAmount + i.brokerFee,
        employeeName: i.employee?.name ?? '',
      }));
  }

  /** 그 매입 건으로 정산 줄을 만든다. 이미 있으면 아무 일도 안 한다. */
  async makeSettlementDraft(intakeId: string) {
    const intake = await this.prisma.purchaseIntake.findUnique({ where: { id: intakeId } });
    if (!intake) throw new NotFoundException('매입 내역을 찾을 수 없습니다.');
    await this.createSettlementDraft(intake);
    return { ok: true };
  }

  /**
   * 차량번호별 차량판매가(원).
   *
   * 같은 차를 두 번 사고팔았으면 최근 것이 맞다.
   * 차량번호는 손으로 적는 값이라 띄어쓰기가 섞여 들어온다 — 정리한 꼴로 맞춘다.
   */
  private async salePrices(): Promise<Map<string, number>> {
    const rows = await this.prisma.purchaseSettlement.findMany({
      where: { salePrice: { gt: 0 } },
      select: { vehicleNumber: true, salePrice: true },
      orderBy: { date: 'asc' },
    });
    // 오래된 것부터 넣어 최근 것이 덮어쓰게 한다.
    return new Map(rows.map((r) => [normalizePlate(r.vehicleNumber), r.salePrice]));
  }

  /**
   * 차량 관리에 올라가 있는 차량번호와, 그중 상품화된 것.
   *
   * 상품화는 차량 관리 쪽 값이라 매입 기록에는 없다. 목록에서 바로 보이고 체크도 여기서
   * 하려면 같이 실어 보내야 한다.
   */
  /**
   * 한 대만 — 저장하고 돌려줄 때 쓴다.
   *
   * 저장 응답에 상품화·차량관리 등록 여부가 안 담겨서, 검차를 켜고 저장해도 화면이 그대로
   * 였다. 새로고침해야 비로소 바뀌니 눌러도 아무 일이 없는 것처럼 보인다. 전부 읽어오는
   * 건 저장 한 번에 과하니 그 차 한 대만 본다.
   */
  private async plateState(vehicleNumber: string): Promise<{ all: Set<string>; prepared: Set<string> }> {
    const plate = normalizePlate(vehicleNumber);
    const row = await this.prisma.managedVehicle.findUnique({
      where: { vehicleNumber: plate },
      select: { vehicleNumber: true, prepared: true },
    });
    return {
      all: row ? new Set([plate]) : new Set(),
      prepared: row?.prepared ? new Set([plate]) : new Set(),
    };
  }

  private async registeredPlates(): Promise<{ all: Set<string>; prepared: Set<string> }> {
    const rows = await this.prisma.managedVehicle.findMany({
      select: { vehicleNumber: true, prepared: true },
    });
    return {
      all: new Set(rows.map((r) => normalizePlate(r.vehicleNumber))),
      prepared: new Set(rows.filter((r) => r.prepared).map((r) => normalizePlate(r.vehicleNumber))),
    };
  }
}

// ── 자동 등록 ──────────────────────────────

/**
 * 카비어에 새 계약이 생기면 매입 관리에 알아서 들어오게 한다.
 *
 * 버튼을 눌러야만 들어오면 누가 언제 눌렀는지에 따라 목록이 달라진다. 계약은 하루에도
 * 몇 건씩 생기는데 그때마다 사람이 챙길 수는 없다.
 *
 * 주기는 CARVIOR_AUTO_IMPORT_MINUTES(기본 10분)로 정하고, 0을 주면 아예 끈다.
 * 카비어가 죽어 있어도 서버는 그대로 돌아야 하므로 실패는 로그만 남기고 넘어간다.
 *
 * 등록자는 CARVIOR_IMPORT_EMPLOYEE_ID, 없으면 가장 먼저 만든 관리자로 남긴다 —
 * 매입 내역은 등록자가 필수라 누구든 하나는 있어야 한다.
 */
@Injectable()
export class CarviorAutoImportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CarviorAutoImportService.name);
  private timer: NodeJS.Timeout | null = null;
  /** 한 번이 늦어지면 다음 차례와 겹친다 — 겹치면 같은 계약을 두 번 넣으려 든다. */
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly intake: PurchaseIntakeService,
    private readonly carvior: CarviorService,
    private readonly realtime: RealtimeGateway,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    const minutes = Number(this.config.get<string>('CARVIOR_AUTO_IMPORT_MINUTES', '10'));
    if (!this.carvior.enabled) {
      this.logger.log('카비어 열쇠가 없어 자동 등록을 켜지 않습니다.');
      return;
    }
    if (!Number.isFinite(minutes) || minutes <= 0) {
      this.logger.log('CARVIOR_AUTO_IMPORT_MINUTES=0 — 자동 등록을 끕니다.');
      return;
    }

    // 서버가 막 뜬 순간엔 DB 연결이 아직 자리를 잡는 중이라 조금 두고 시작한다.
    // 첫 바퀴도 상사를 못 박는다 — 아래 setInterval 과 같은 이유다.
    setTimeout(() => void runForAnyone(() => this.tick()), 30_000).unref?.();
    this.timer = setInterval(() => void runForAnyone(() => this.tick()), minutes * 60_000);
    this.timer.unref?.();
    this.logger.log(`카비어 자동 등록 ${minutes}분마다`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const employeeId = await this.importerId();
      if (!employeeId) {
        this.logger.warn('등록자로 쓸 관리자가 없어 자동 등록을 건너뜁니다.');
        return;
      }

      const res = (await this.intake.importFromCarvior(employeeId, false)) as {
        imported: number;
      };

      /*
        검차 리포트도 같이 붙인다.

        리포트는 계약이 들어온 뒤에 붙는다 — 등록할 때는 아직 없고, 몇 시간 뒤에
        생긴다. 그래서 등록만 자동으로 돌려 놓으면 리포트는 영영 빈 칸으로 남고,
        누군가 [검차 리포트 가져오기]를 눌러 줘야만 들어왔다. 아무도 안 누른다.

        붙일 게 없으면 아무것도 안 한다 — 저쪽이 주소를 안 주는 건은 건드리지 않는다.
      */
      const reports = await this.intake.syncReports();

      // 새로 들어온 게 없으면 조용히 넘어간다 — 10분마다 로그를 남길 일이 아니다.
      if (res.imported > 0 || reports.updated > 0) {
        const what = [
          res.imported > 0 && `${res.imported}건 등록`,
          reports.updated > 0 && `검차 리포트 ${reports.updated}건`,
        ]
          .filter(Boolean)
          .join(' · ');
        this.logger.log(`카비어에서 ${what}했습니다.`);
        this.realtime.toAll(REALTIME_EVENT.purchaseIntake, { imported: res.imported });
      }
    } catch (e) {
      this.logger.warn(`카비어 자동 등록 실패: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async importerId(): Promise<string | null> {
    const configured = this.config.get<string>('CARVIOR_IMPORT_EMPLOYEE_ID', '');
    if (configured) {
      const found = await this.prisma.employee.findUnique({
        where: { id: configured },
        select: { id: true },
      });
      if (found) return found.id;
      this.logger.warn(`CARVIOR_IMPORT_EMPLOYEE_ID(${configured}) 로 직원을 찾지 못했습니다.`);
    }

    const admin = await this.prisma.employee.findFirst({
      where: { role: Role.ADMIN, active: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return admin?.id ?? null;
  }
}

// ── Controller ──────────────────────────────

/**
 * 매입 관리 — 차를 사올 때 받아 적는 인수 내역.
 *
 * 등록하면 같은 차량번호로 차량관리에도 차가 생긴다(이미 있으면 차명만 맞춘다).
 * 매입 담당이 직접 적는 화면이라 관리자로 막지 않는다 — 등록자는 기록에 남는다.
 */
@Controller('purchase-intake')
export class PurchaseIntakeController {
  constructor(private readonly intake: PurchaseIntakeService) {}

  @Get()
  findAll(@Query() query: PurchaseIntakeQueryDto) {
    return this.intake.findAll(query);
  }

  /**
   * 그 차를 매입할 때 센 판·덴트 개수.
   *
   * 정산에서 판금집 이름을 적을 때 금액을 채우는 데 쓴다. 금액·고객 같은 건 안 내려준다 —
   * 필요한 값만 준다.
   */
  /** 검차 리포트 주소를 카비어에서 다시 받아 붙인다 */
  @Post('carvior/reports')
  syncReports() {
    return this.intake.syncReports();
  }

  @Get('check')
  async check(@Query('plate') plate = '') {
    return this.intake.checkOf(plate);
  }

  /** 같은 차가 이미 들어와 있는지 — 차량번호를 치는 동안 먼저 알려 준다 */
  @Get('duplicate')
  duplicate(@Query('plate') plate = '') {
    return this.intake.checkDuplicate(plate);
  }

  /** 매입방에 다시 올린다 — 검차가 끝나 빈 줄이 채워진 뒤에 누른다 */
  @Post(':id/repost')
  repost(@Param('id') id: string) {
    return this.intake.repost(id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePurchaseIntakeDto) {
    return this.intake.create(user, dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdatePurchaseIntakeDto) {
    return this.intake.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string) {
    await this.intake.remove(id);
  }

  /** 정산에만 있고 매입 등록이 없는 차 — 무엇이 들어오는지 먼저 본다 */
  @Get('pullable')
  findPullable() {
    return this.intake.findPullable();
  }

  /** 정산에서 끌어와 매입 줄을 만든다 */
  @Post('pull')
  pull(@CurrentUser() user: AuthUser) {
    return this.intake.pullFromSettlements(user);
  }

  /** 매입했는데 정산 줄이 아직 없는 차 — 정산 화면에서 만들어 채운다. */
  @Get('settlement-drafts')
  findSettlementDrafts() {
    return this.intake.findSettlementDrafts();
  }

  /** 그 매입 건으로 정산 줄을 만든다. */
  @Post('settlement-drafts/:intakeId')
  makeSettlementDraft(@Param('intakeId') intakeId: string) {
    return this.intake.makeSettlementDraft(intakeId);
  }

  /** 카비어 계약 일괄 등록 — 무엇이 들어오고 무엇이 빠지는지 먼저 본다. */
  @Get('carvior/preview')
  preview(@CurrentUser() user: AuthUser) {
    return this.intake.importFromCarvior(user.id, true);
  }

  @Post('carvior/import')
  importCarvior(@CurrentUser() user: AuthUser) {
    return this.intake.importFromCarvior(user.id, false);
  }
}

@Module({
  imports: [CarviorModule, RealtimeModule, PushModule],
  controllers: [PurchaseIntakeController],
  providers: [PurchaseIntakeService, CarviorAutoImportService],
})
export class PurchaseIntakeModule {}
