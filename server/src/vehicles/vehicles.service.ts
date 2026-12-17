import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { canSeeLedger } from "../auth/office-manager";
import type { AuthUser } from "../auth/current-user.decorator";
import { ConsultationKind, ConsultationStatus, Prisma, VehicleExpenseKind } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { TelegramService } from "../telegram/telegram.module";
import { SalePriceService } from '../sale-price/sale-price.service';
import { assertVehicleEditor } from '../auth/vehicle-editor';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  monthRange,
  toDateOnly,
  toDateOnlyOrNull,
  todayKst,
} from "../common/date.util";
import {
  PLATE_DUPLICATE_MESSAGE,
  PLATE_FORMAT_MESSAGE,
  PLATE_NOT_FOUND_MESSAGE,
  isValidPlate,
  normalizePlate,
  plateTailOf,
} from "./vehicle.rules";
import type {
  SetWorkStageDto,
  CreateVehicleDto,
  CreateVehicleExpenseDto,
  RegisterSoldVehicleDto,
  StockImportRowDto,
  UpdateVehicleDto,
  UpdateVehicleExpenseDto,
} from "./dto/vehicle.dto";

@Injectable()
export class VehiclesService {
  private readonly logger = new Logger(VehiclesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
    // 매도금액은 네 곳에 같이 들어간다 — 퍼뜨리는 일은 sale-price 한 곳에서 한다
    private readonly salePrice: SalePriceService,
  ) {}

  /**
   * 바뀐 것 중 온 직원이 알아야 하는 것만 공지방에 띄운다.
   *
   * 상품화가 끝났는지, 광고가 내려갔는지, 차가 팔렸는지 — 지금은 화면에 들어가 봐야
   * 안다. 매입팀이 상품화를 끝내도 상담 받는 사람은 모르고, 차가 팔려도 주차 옮기는
   * 사람은 모른다. 그래서 같은 걸 카톡으로 다시 묻는다.
   *
   * 금액은 안 보낸다. 이 방은 전 직원이 보는 자리다.
   */
  private announceChange(
    before: { prepared: boolean; advertised: boolean; offerDate: Date | null; transferDate: Date | null; soldDate: Date | null },
    after: {
      vehicleNumber: string;
      vehicleModel: string;
      prepared: boolean;
      advertised: boolean;
      offerDate: Date | null;
      transferDate: Date | null;
      soldDate: Date | null;
    },
  ): void {
    const car = `<b>${after.vehicleNumber}</b> ${after.vehicleModel}`;
    const became = (b: Date | null, a: Date | null) => !b && !!a;

    /*
      판 것이 먼저다.

      팔린 차는 상품화도 제시도 광고도 더는 볼 일이 없다. 같은 저장에 여러 칸이 바뀌어도
      이 한 줄만 나간다 — 판 차 얘기에 "이제 광고하세요"가 섞이면 읽는 사람이 헷갈린다.
    */
    if (became(before.soldDate, after.soldDate)) {
      this.telegram.notify(
        [`🚗 <b>판매완료</b>`, car, '', '➡️ 다음: 주차 자리 비우기 · 광고 내리기'].join('\n'),
      );
      return;
    }

    if (!before.prepared && after.prepared) {
      this.telegram.notify([`✨ <b>상품화 완료</b>`, car, '', '➡️ 다음: 캐피탈에 제시'].join('\n'));
    } else if (before.prepared && !after.prepared) {
      this.telegram.notify([`↩️ <b>상품화 해제</b>`, car].join('\n'));
    }

    if (became(before.offerDate, after.offerDate)) {
      this.telegram.notify([`📋 <b>제시 완료</b>`, car, '', '➡️ 다음: 광고 올리기'].join('\n'));
    }

    // 상품화를 끄면 광고도 같이 꺼진다 — 그건 위에서 이미 알렸으니 겹쳐 보내지 않는다
    if (before.advertised !== after.advertised && before.prepared === after.prepared) {
      this.telegram.notify(
        after.advertised
          ? [`📢 <b>광고 등록</b>`, car, '', '➡️ 이제 손님을 받습니다'].join('\n')
          : [`🔻 <b>광고 내림</b>`, car].join('\n'),
      );
    }

    /*
      이전을 하면 그날부터 재검 기한이 돈다.

      재검은 놓치면 과태료가 붙는데, 이전한 사람과 재검 챙기는 사람이 달라서 그냥 흘러간다.
      시작된 날에 한 번 알려 두면 주차장 화면의 빨간 칸이 뜨기 전에 챙길 수 있다.
    */
    if (became(before.transferDate, after.transferDate)) {
      this.telegram.notify(
        [`📝 <b>이전 완료</b>`, car, '', '➡️ 오늘부터 재검 기한이 시작됩니다'].join('\n'),
      );
    }
  }

  /**
   * 날짜를 YYYY-MM-DD 로 내려보낸다.
   *
   * 그냥 두면 ISO 시각(2026-09-03T00:00:00.000Z)으로 나가는데, 화면의 날짜 입력칸이
   * 그걸 못 읽어 빈칸으로 보인다. 다른 화면(근태·매입)도 같은 방식이다.
   */
  private toView<
    T extends {
      offerDate: Date | null;
      transferDate: Date | null;
      repayDate: Date | null;
      soldDate: Date | null;
      firstRegisteredOn: Date | null;
      vehicleNumber?: string;
    },
  >(row: T, soldPlates?: Set<string>, intakes?: Map<string, { amount: number; date: string }>) {
    return {
      ...row,
      offerDate: formatDateOnlyOrNull(row.offerDate),
      transferDate: formatDateOnlyOrNull(row.transferDate),
      repayDate: formatDateOnlyOrNull(row.repayDate),
      soldDate: formatDateOnlyOrNull(row.soldDate),
      firstRegisteredOn: formatDateOnlyOrNull(row.firstRegisteredOn),
      /**
       * 출고 예정 — 상담이 판매완료로 찍혔는데 아직 매도일자를 안 적은 차.
       *
       * 저장하지 않고 조회할 때 상담과 맞춰 낸다. 상담 상태는 언제든 바뀌는데
       * 차 쪽에 복사해두면 두 곳이 어긋난다.
       * 목록을 안 거쳐 들어온 경우(단건 조회)에는 알 수 없어 false 로 둔다.
       */
      releasePending:
        row.soldDate == null && (soldPlates?.has(normalizePlate(row.vehicleNumber ?? '')) ?? false),
      /**
       * 매입 관리에 적은 매입금액(원)과 매입일.
       *
       * 차에도 priceManwon 이 있지만 그건 주차 배치를 가리려고 매입할 때 복사해둔 값이라
       * 나중에 금액을 고치면 어긋난다. 얼마에 언제 샀는지는 매입 관리가 원본이라 그걸 읽는다.
       * 매입일은 제시 대상을 달별로 볼 때 쓴다 — 아직 제시를 안 한 차라 볼 날짜가 그것뿐이다.
       * 목록을 안 거쳐 들어온 경우(단건 조회)에는 알 수 없어 null 로 둔다.
       */
      intakeAmount: intakes?.get(normalizePlate(row.vehicleNumber ?? ''))?.amount ?? null,
      intakeDate: intakes?.get(normalizePlate(row.vehicleNumber ?? ''))?.date ?? null,
    };
  }

  /**
   * 차량번호별 매입 기록 — 얼마에 언제 샀는가.
   *
   * 같은 차를 두 번 매입하는 일이 있다(팔았다 되사오는 경우). 그때는 최근 것이 맞다.
   * 차량번호는 손으로 적는 값이라 띄어쓰기가 섞여 들어온다 — 정리한 꼴로 맞춘다.
   */
  private async intakes(): Promise<Map<string, { amount: number; date: string }>> {
    const rows = await this.prisma.purchaseIntake.findMany({
      select: { vehicleNumber: true, purchaseAmount: true, date: true },
      orderBy: { date: 'asc' },
    });
    // 오래된 것부터 넣어 최근 것이 덮어쓰게 한다.
    return new Map(
      rows.map((r) => [
        normalizePlate(r.vehicleNumber),
        { amount: r.purchaseAmount, date: formatDateOnly(r.date) },
      ]),
    );
  }

  /** 상담이 판매완료로 찍힌 차량번호 — 출고 예정을 가리는 데 쓴다. */
  private async soldPlates(): Promise<Set<string>> {
    const rows = await this.prisma.consultation.findMany({
      where: { status: ConsultationStatus.SOLD },
      select: { vehicleNumber: true },
      distinct: ['vehicleNumber'],
    });
    // 차량번호는 사람이 손으로 적는 값이라 띄어쓰기가 섞여 들어온다. 정리한 꼴로 맞춘다.
    return new Set(rows.map((r) => normalizePlate(r.vehicleNumber)));
  }

  // ── 외부 이동 차량 리스트 ──────────────────────────────

  findAll(params: { q?: string }) {
    const where: Prisma.ManagedVehicleWhereInput = params.q
      ? {
          OR: [
            { vehicleNumber: { contains: params.q } },
            { vehicleModel: { contains: params.q } },
          ],
        }
      : {};

    // 어느 리스트에 뜰지는 체크박스 조합으로 화면에서 정한다(vehicle.rules 참고).
    return Promise.all([
      this.prisma.managedVehicle.findMany({ where, orderBy: { createdAt: "desc" } }),
      this.soldPlates(),
      this.intakes(),
    ]).then(([rows, sold, intakes]) => rows.map((r) => this.toView(r, sold, intakes)));
  }

  /**
   * 매입했는데 차량 관리에 없는 차.
   *
   * 매입을 적으면 차량 관리에도 같이 올라간다. 그런데 차량번호 형식이 규칙과 다르거나
   * 저장이 막히면 조용히 건너뛴다 — 매입 기록을 못 남기는 것보다는 낫다고 봤기 때문이다.
   * 그 대신 빠진 차가 어디에도 안 보여서 제시 대상에 안 뜨는 일이 생긴다.
   *
   * 여기서 그걸 드러낸다. 왜 빠졌는지도 같이 준다 — 차량번호가 잘못됐으면 매입 관리에서
   * 고쳐야지 여기서 등록만 눌러서는 안 된다.
   */
  async findUnregisteredIntakes() {
    const [intakes, vehicles] = await Promise.all([
      this.prisma.purchaseIntake.findMany({
        select: {
          vehicleNumber: true,
          vehicleName: true,
          modelYear: true,
          mileage: true,
          checkedMileage: true,
          purchaseAmount: true,
          firstRegisteredOn: true,
          fuel: true,
          date: true,
        },
        orderBy: { date: 'desc' },
      }),
      this.prisma.managedVehicle.findMany({ select: { vehicleNumber: true } }),
    ]);

    const known = new Set(vehicles.map((v) => normalizePlate(v.vehicleNumber)));
    const seen = new Set<string>();

    return intakes
      .filter((i) => {
        const plate = normalizePlate(i.vehicleNumber);
        // 같은 차를 두 번 매입하는 일이 있다(팔았다 되사오는 경우). 목록에는 한 번만 올린다.
        if (!plate || known.has(plate) || seen.has(plate)) return false;
        seen.add(plate);
        return true;
      })
      .map((i) => ({
        vehicleNumber: i.vehicleNumber,
        vehicleModel: i.vehicleName,
        modelYear: i.modelYear,
        mileage: i.checkedMileage || i.mileage,
        purchasedOn: formatDateOnly(i.date),
        reason: isValidPlate(normalizePlate(i.vehicleNumber))
          ? null
          : '차량번호 형식이 규칙과 달라 등록되지 않았습니다. 매입 관리에서 고쳐 주세요.',
      }));
  }

  /**
   * 그 차를 차량 관리에 올린다.
   *
   * 매입 관리에 적힌 값을 그대로 가져온다 — 제시 가능 여부를 가리는 연식·주행거리까지
   * 같이 넣어야 올리자마자 제시 대상에 뜬다.
   */
  async registerFromIntake(vehicleNumber: string) {
    const plate = this.assertPlate(vehicleNumber);
    const intake = await this.prisma.purchaseIntake.findFirst({
      where: { vehicleNumber: { in: [plate, vehicleNumber] } },
      orderBy: { date: 'desc' },
    });
    if (!intake) throw new NotFoundException('매입 내역을 찾을 수 없습니다.');

    const row = await this.prisma.managedVehicle.upsert({
      where: { vehicleNumber: plate },
      create: {
        vehicleNumber: plate,
        plateTail: plateTailOf(plate),
        vehicleModel: intake.vehicleName.trim(),
        priceManwon: Math.round(intake.purchaseAmount / 10_000),
        fuel: intake.fuel,
        modelYear: intake.modelYear,
        mileage: intake.checkedMileage || intake.mileage,
        firstRegisteredOn: intake.firstRegisteredOn,
      },
      update: {},
    });
    return this.toView(row);
  }

  /**
   * 판매완료로 찍혔는데 차량 관리에 아예 없는 차.
   *
   * 알선처럼 우리가 안 사온 차는 차량 관리에 등록되지 않는다. 그래도 판 건 판 거라
   * 매도 차량으로 남아야 한다 — 언제 무엇을 넘겼는지가 없으면 나중에 맞춰볼 게 없다.
   *
   * 여기서는 알려주기만 한다. 매도일자를 적는 순간 registerSold 가 차를 만든다 —
   * 조회하면서 데이터를 만들어두면 안 쓸 차까지 목록에 쌓인다.
   */
  async findUnregisteredSold() {
    const [consultations, vehicles] = await Promise.all([
      this.prisma.consultation.findMany({
        where: { status: ConsultationStatus.SOLD },
        select: { id: true, vehicleNumber: true, vehicleName: true, date: true, kind: true, content: true },
        orderBy: { date: 'desc' },
      }),
      this.prisma.managedVehicle.findMany({ select: { vehicleNumber: true, plateTail: true, soldDate: true } }),
    ]);

    const known = new Set(vehicles.map((v) => normalizePlate(v.vehicleNumber)));
    const seen = new Set<string>();

    return consultations
      .filter((c) => {
        const plate = normalizePlate(c.vehicleNumber);
        // 같은 차로 상담이 여러 번 오는 일이 흔하다. 목록에는 한 번만 올린다.
        if (!plate || known.has(plate) || seen.has(plate)) return false;
        seen.add(plate);
        return true;
      })
      .map((c) => {
        const plate = normalizePlate(c.vehicleNumber);
        /*
          뒤 네 자리가 같은 차를 찾아 둔다.

          전화를 받으면서 뒤 네 자리만 친 상담이 많다 — 7618 로 적힌 알티마가 실은
          26무7618 이다. 그 차가 차량 관리에 멀쩡히 있는데 번호가 짧아서 못 맞춘
          것뿐이라, 후보를 같이 내려주면 화면에서 눌러 고칠 수 있다.

          두 대가 걸리는 일이 있다(3739 가 05고3739 와 19가3739 둘이다). 그건 사람이
          골라야 하므로 다 내려준다.
        */
        const tail = plate.length >= 4 ? plate.slice(-4) : plate;
        const matches = plate.length < 7
          ? vehicles
              .filter((v) => v.plateTail === tail)
              .map((v) => ({ vehicleNumber: v.vehicleNumber, soldOn: formatDateOnlyOrNull(v.soldDate) }))
          : [];

        return {
          consultationId: c.id,
          vehicleNumber: c.vehicleNumber,
          vehicleModel: c.vehicleName,
          soldOn: formatDateOnly(c.date),
          kind: c.kind,
          matches,
          /*
            우리가 사온 차가 아닌 종류 — 차량 관리에 없는 게 당연하다.

            알선·수출만 보다가 '기타'를 빠뜨렸다. 기타는 파는 사람이 우리 직원이 아니라
            남의 딜러·상사가 파는 건이라(담당자 자리에 그 이름이 들어간다) 그것도 우리
            차가 아니다 — 열세 줄 중 열 줄이 기타인데 표가 하나만 붙어 있었다.

            고른 종류보다 적힌 내용이 사실에 가깝다. 알선으로 골라 놓고 내용에 '수출'이라
            적는 일이 많아서, 상담 화면이 쓰는 규칙과 같게 본다.
          */
          brokered: c.kind !== ConsultationKind.SALE || (c.content ?? '').includes('수출'),
        };
      });
  }

  /**
   * 차량 관리에 없는 차를 매도로 남긴다.
   *
   * 차를 만들고 매도일자를 적는다. 이미 있으면 날짜만 고친다 — 두 번 눌러도 같은 결과다.
   * 매입가·연식 같은 건 비워둔다. 나중에 매입 관리에서 채우면 그대로 이어진다.
   */
  async registerSold(dto: RegisterSoldVehicleDto) {
    const vehicleNumber = this.assertPlate(dto.vehicleNumber);
    const found = await this.prisma.managedVehicle.findFirst({
      where: { vehicleNumber: { in: [vehicleNumber, dto.vehicleNumber] } },
      select: { id: true },
    });

    const soldDate = toDateOnlyOrNull(dto.soldDate);
    /*
      알선차라는 표를 같이 단다.

      남의 상사 차를 알선으로 팔면 매도는 매도인데 우리가 판 대수에 섞이면 안 된다 —
      사무장이 오늘 매도 대수를 보는데 알선 건이 끼어 있으면 나중에 맞춰볼 수가 없다.

      이미 있는 차에는 표를 끄지 않는다. 우리가 사온 차로 들어와 있던 것을 알선으로
      바꿔 버리면 매입이 통째로 어긋난다 — 켜는 쪽으로만 간다.
    */
    const brokered = dto.brokered === true;
    const row = found
      ? await this.prisma.managedVehicle.update({
          where: { id: found.id },
          data: { soldDate, ...(brokered ? { brokered: true } : {}) },
        })
      : await this.prisma.managedVehicle.create({
          data: {
            vehicleNumber,
            plateTail: plateTailOf(vehicleNumber),
            vehicleModel: dto.vehicleModel?.trim() || '',
            soldDate,
            brokered,
          },
        });
    return this.toView(row);
  }

  /** 뒤 4자리로 찾기 — 여러 대면 화면에서 선택박스를 띄운다. */
  findByTail(tail: string) {
    return this.prisma.managedVehicle.findMany({
      where: { plateTail: tail },
      orderBy: { vehicleNumber: "asc" },
    });
  }

  async create(dto: CreateVehicleDto) {
    const vehicleNumber = this.assertPlate(dto.vehicleNumber);
    await this.assertNotDuplicated(vehicleNumber);

    return this.prisma.managedVehicle
      .create({
        data: {
          vehicleNumber,
          plateTail: plateTailOf(vehicleNumber),
          vehicleModel: dto.vehicleModel.trim(),
        },
      })
      .then((row) => this.toView(row));
  }

  /**
   * 재고차량 장부를 한 번에 올린다.
   *
   * 이미 있는 차는 재고 금융 칸만 채운다 — 상품화·주차 같은 값은 이 장부에 없어서
   * 덮어쓰면 지우는 꼴이 된다. 없는 차는 새로 만든다.
   *
   * 이전일자는 제시일자와 같은 날로 넣는다(장부에 따로 적는 칸이 없다).
   * 여기까지 들어오면 할부사·재고금액·상환일자가 다 차서 곧바로 재고차량이 되고,
   * 상환일자가 있으니 상환 예정에도 그 달로 잡힌다.
   */
  async importStock(rows: StockImportRowDto[]) {
    let created = 0;
    let updated = 0;

    for (const row of rows) {
      const vehicleNumber = this.assertPlate(row.vehicleNumber);
      const stock = {
        vehicleModel: row.vehicleModel.trim(),
        ...(row.modelYear ? { modelYear: row.modelYear.trim() } : {}),
        offerDate: toDateOnly(row.offerDate),
        // 제시일자와 같은 날 — 사무장님 장부 기준이다
        transferDate: toDateOnly(row.offerDate),
        stockCapital: row.stockCapital.trim(),
        stockAmount: row.stockAmount,
        repayDate: toDateOnly(row.repayDate),
      };

      const existing = await this.prisma.managedVehicle.findUnique({
        where: { vehicleNumber },
        select: { id: true },
      });

      if (existing) {
        await this.prisma.managedVehicle.update({ where: { id: existing.id }, data: stock });
        updated += 1;
      } else {
        await this.prisma.managedVehicle.create({
          data: { vehicleNumber, plateTail: plateTailOf(vehicleNumber), ...stock },
        });
        created += 1;
      }
    }

    return { created, updated, total: rows.length };
  }

  /**
   * 캐피탈사별로 그동안 쓴 재고 금융.
   *
   * 재고 금융을 쓰면 그 회사 할부를 얼마 이상 깔아 줘야 하는 약정이 있다. 얼마를 썼는지
   * 알아야 얼마를 깔아야 하는지가 나온다 — 의무액을 내는 규칙은 화면에 있다.
   *
   * 언제 썼는지는 제시일자로 본다. 캐피탈에 넣은 날이 곧 그 돈을 쓴 날이다.
   */
  async capitalUsage(months: number) {
    const span = Math.min(Math.max(Math.trunc(months) || 3, 1), 12);
    const today = todayKst();
    const [y, m] = today.split('-').map(Number);
    // 이번 달을 포함해 span 달 — 7·8·9월처럼 묶어 본다
    const from = new Date(Date.UTC(y, m - span, 1));
    const to = new Date(Date.UTC(y, m, 1));

    const grouped = await this.prisma.managedVehicle.groupBy({
      by: ['stockCapital'],
      where: { offerDate: { gte: from, lt: to }, stockAmount: { gt: 0 }, stockCapital: { not: '' } },
      _sum: { stockAmount: true },
      _count: { _all: true },
    });

    return {
      from: formatDateOnly(from),
      // 마지막 날을 보여줘야 "어디까지 센 것인가"가 분명하다
      to: formatDateOnly(new Date(to.getTime() - 86_400_000)),
      months: span,
      usage: grouped.map((g) => ({
        capital: g.stockCapital,
        used: g._sum.stockAmount ?? 0,
        count: g._count._all,
      })),
    };
  }

  async update(id: string, dto: UpdateVehicleDto) {
    const current = await this.findOne(id);

    const vehicleNumber =
      dto.vehicleNumber !== undefined
        ? this.assertPlate(dto.vehicleNumber)
        : undefined;
    if (vehicleNumber && vehicleNumber !== current.vehicleNumber) {
      await this.assertNotDuplicated(vehicleNumber);
    }

    // 광고완료는 화면에서 뺐다(상품화 하나로 합쳤다). 다만 칸은 남아 있어서, 예전 값이
    // 상품화 없이 켜져 있는 채로 남지 않게 상품화를 끄면 같이 꺼둔다.
    const prepared = dto.prepared ?? current.prepared;
    const advertised = prepared
      ? (dto.advertised ?? current.advertised)
      : false;

    return this.prisma.managedVehicle
      .update({
        where: { id },
        data: {
          ...(vehicleNumber
            ? { vehicleNumber, plateTail: plateTailOf(vehicleNumber) }
            : {}),
          ...(dto.vehicleModel !== undefined
            ? { vehicleModel: dto.vehicleModel.trim() }
            : {}),
          ...(dto.prepared !== undefined ? { prepared } : {}),
          ...(dto.prepared !== undefined || dto.advertised !== undefined
            ? { advertised }
            : {}),
          ...(dto.moveBlocked !== undefined
            ? { moveBlocked: dto.moveBlocked }
            : {}),
          ...(dto.priceManwon !== undefined
            ? { priceManwon: dto.priceManwon }
            : {}),
          ...(dto.fuel !== undefined ? { fuel: dto.fuel.trim() } : {}),
          ...(dto.bodyType !== undefined ? { bodyType: dto.bodyType } : {}),
          ...(dto.saleType !== undefined ? { saleType: dto.saleType } : {}),
          ...(dto.isTaxi !== undefined ? { isTaxi: dto.isTaxi } : {}),
          ...(dto.modelYear !== undefined
            ? { modelYear: dto.modelYear.trim() }
            : {}),
          ...(dto.mileage !== undefined ? { mileage: dto.mileage } : {}),
          ...(dto.cashVehicle !== undefined ? { cashVehicle: dto.cashVehicle } : {}),
          ...(dto.firstRegisteredOn !== undefined
            ? { firstRegisteredOn: toDateOnlyOrNull(dto.firstRegisteredOn) }
            : {}),
          ...(dto.offerDate !== undefined
            ? { offerDate: toDateOnlyOrNull(dto.offerDate) }
            : {}),
          ...(dto.soldDate !== undefined ? { soldDate: toDateOnlyOrNull(dto.soldDate) } : {}),
          ...(dto.transferDate !== undefined
            ? { transferDate: toDateOnlyOrNull(dto.transferDate) }
            : {}),
          ...(dto.repayDate !== undefined
            ? { repayDate: toDateOnlyOrNull(dto.repayDate) }
            : {}),
          ...(dto.stockCapital !== undefined
            ? { stockCapital: dto.stockCapital.trim() }
            : {}),
          ...(dto.adCost !== undefined ? { adCost: dto.adCost } : {}),
          ...(dto.stockAmount !== undefined
            ? { stockAmount: dto.stockAmount }
            : {}),
          ...(dto.salePrice !== undefined ? { salePrice: dto.salePrice } : {}),
        },
      })
      .then(async (row) => {
        this.announceChange(current, row);
        /*
          매도금액을 적었으면 나머지 세 곳에도 같이 넣는다 — 상담의 차량판매가,
          알선 정산의 실 차량판매가, 매입 정산의 차량판매가가 다 같은 값이다.
          못 넣어도 이 차는 저장된 뒤다(sale-price 안에서 삼킨다).
        */
        if ((dto.salePrice ?? 0) > 0) {
          void (await this.salePrice.spread(row.vehicleNumber, row.salePrice, 'vehicle'));
        }
        return this.toView(row);
      });
  }

  /** 차량을 지우면 그 차의 주유·배터리 이력도 함께 사라진다(FK Cascade). */
  /**
   * 차를 지운다.
   *
   * 번호를 잘못 적어 생긴 유령 차가 목록에 남는다(69로6983 을 69오6983 으로 적는 식).
   * 차명도 매입가도 없이 떠 있어 제시 대상 수만 부풀린다.
   *
   * 아무것도 안 적힌 줄은 누구나 지운다. 하나라도 적힌 줄은 막는다 — 지우는 건 되돌릴
   * 수 없고, 주유·배터리 이력까지 같이 날아간다.
   *
   * 다만 아주 막아 두면 정작 지워야 할 줄을 못 지운다. 번호를 잘못 적은 줄에 차명과
   * 매입가까지 적혀 있는 일이 있는데(377모4380 이 그랬다), 그건 같은 차가 두 번 들어간
   * 것이라 한쪽은 반드시 지워야 한다. 그래서 사무장·관리자는 force 로 넘어갈 수 있게
   * 둔다 — 무엇이 사라지는지는 화면에서 먼저 보여 준다.
   */
  async remove(id: string, user?: AuthUser, force = false) {
    const row = await this.findOne(id);

    const marks = [
      row.offerDate && '제시일자',
      row.transferDate && '이전일자',
      row.soldDate && '매도일자',
      row.stockAmount > 0 && '재고금액',
      row.repayDate && '상환일자',
      row.prepared && '상품화',
      row.priceManwon > 0 && '매입가',
      row.vehicleModel.trim() && '차명',
    ].filter(Boolean) as string[];

    const mayForce = force && canSeeLedger(user?.position);

    if (marks.length > 0 && !mayForce) {
      throw new BadRequestException(
        `${marks.join(' · ')}가 적혀 있어 지울 수 없습니다. 사무장·관리자만 지울 수 있습니다.`,
      );
    }

    const expenses = await this.prisma.vehicleExpenseLog.count({ where: { vehicleId: id } });
    if (expenses > 0 && !mayForce) {
      throw new BadRequestException(`주유·배터리 이력이 ${expenses}건 있어 지울 수 없습니다.`);
    }

    // 되돌릴 수 없는 일이라 무엇을 지웠는지는 남긴다
    if (marks.length > 0 || expenses > 0) {
      this.logger.warn(
        `${row.vehicleNumber} 차량관리 줄을 지웠습니다(${user?.name ?? '?'}) — ` +
          `${marks.join(' · ') || '적힌 값 없음'}${expenses > 0 ? ` · 주유·배터리 이력 ${expenses}건` : ''}`,
      );
    }

    await this.prisma.managedVehicle.delete({ where: { id } });
  }

  async findOne(id: string) {
    const row = await this.prisma.managedVehicle.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(PLATE_NOT_FOUND_MESSAGE);
    return row;
  }

  // ── 주유 · 배터리 이력 ────────────────────────────────

  private readonly expenseInclude = {
    vehicle: { select: { id: true, vehicleNumber: true, vehicleModel: true } },
    employee: { select: { id: true, name: true } },
  };

  private toExpenseView<T extends { date: Date }>(row: T) {
    return { ...row, date: formatDateOnly(row.date) };
  }

  async findExpenses(params: {
    kind?: VehicleExpenseKind;
    vehicleId?: string;
    month?: string;
  }) {
    const where: Prisma.VehicleExpenseLogWhereInput = {
      ...(params.kind ? { kind: params.kind } : {}),
      ...(params.vehicleId ? { vehicleId: params.vehicleId } : {}),
      ...(params.month ? { date: monthRange(params.month) } : {}),
    };

    const rows = await this.prisma.vehicleExpenseLog.findMany({
      where,
      include: this.expenseInclude,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    });
    return rows.map((r) => this.toExpenseView(r));
  }

  async createExpense(employeeId: string, dto: CreateVehicleExpenseDto) {
    await this.findOne(dto.vehicleId);
    this.assertNoteAllowed(dto.kind, dto.note);

    const row = await this.prisma.vehicleExpenseLog.create({
      data: {
        vehicleId: dto.vehicleId,
        kind: dto.kind,
        amount: dto.amount,
        // 날짜를 안 주면 등록 시점(서버 기준 오늘, KST)으로 남긴다.
        date: toDateOnly(dto.date ?? todayKst()),
        note: dto.note ?? null,
        memo: dto.memo?.trim() ?? "",
        employeeId,
      },
      include: this.expenseInclude,
    });
    return this.toExpenseView(row);
  }

  async updateExpense(id: string, dto: UpdateVehicleExpenseDto) {
    const current = await this.findExpense(id);
    this.assertNoteAllowed(current.kind, dto.note);

    const row = await this.prisma.vehicleExpenseLog.update({
      where: { id },
      data: {
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.date !== undefined ? { date: toDateOnly(dto.date) } : {}),
        ...(dto.note !== undefined ? { note: dto.note } : {}),
        ...(dto.memo !== undefined ? { memo: dto.memo.trim() } : {}),
      },
      include: this.expenseInclude,
    });
    return this.toExpenseView(row);
  }

  async removeExpense(id: string) {
    await this.findExpense(id);
    await this.prisma.vehicleExpenseLog.delete({ where: { id } });
  }

  private async findExpense(id: string) {
    const row = await this.prisma.vehicleExpenseLog.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException("등록된 이력을 찾을 수 없습니다.");
    return row;
  }

  /** 비고(상품중/시승중/판매완료)는 주유에만 있다. */
  private assertNoteAllowed(
    kind: VehicleExpenseKind,
    note?: string | null,
  ): void {
    // 주유가 아닌 것을 하나씩 나열하면 종류가 늘 때마다 빠뜨린다 — 주유만 통과시킨다.
    if (note && kind !== VehicleExpenseKind.FUEL) {
      throw new BadRequestException("주유 등록에만 비고를 쓸 수 있습니다.");
    }
  }

  private assertPlate(value: string): string {
    const vehicleNumber = normalizePlate(value);
    if (!isValidPlate(vehicleNumber))
      throw new BadRequestException(PLATE_FORMAT_MESSAGE);
    return vehicleNumber;
  }

  private async assertNotDuplicated(vehicleNumber: string): Promise<void> {
    const existing = await this.prisma.managedVehicle.findUnique({
      where: { vehicleNumber },
      select: { id: true },
    });
    if (existing) throw new ConflictException(PLATE_DUPLICATE_MESSAGE);
  }
  /**
   * 차가 지금 어디 가 있나를 찍는다 — 차 한 대에 한 줄.
   *
   * 보낼 때 고치고 돌아오면 다시 고친다. 몇 번 갔다 왔는지는 세지 않는다(비용 명세가
   * 이미 센다). 그래서 upsert 다 — 같은 차를 또 보내면 앞 기록을 덮는다.
   *
   * 우리 마당으로 되돌리면 업체 이름과 내보낸 날을 비운다. 안 비우면 "우리 마당에
   * 있는데 대산에 12월 3일 보냄" 같은 줄이 남아서, 읽는 사람이 어느 쪽을 믿어야 할지 모른다.
   */
  async setWorkStage(actor: AuthUser, dto: SetWorkStageDto) {
    /*
      권한을 본다.

      처음에는 전 직원에게 열어 뒀다 — 차를 싣고 가는 사람과 적는 사람이 다르면
      적는 일이 하루 미뤄지기 때문이다. 그 걱정은 그대로지만, 답이 "전부 열기" 는
      아니다. 대표님이 그 직원에게 권한을 넘기시면 된다(vehicleEditor).
    */
    assertVehicleEditor(actor);
    const employeeId = actor.id;
    const plate = normalizePlate(dto.vehicleNumber);
    if (!plate) throw new BadRequestException('차량번호를 적어 주세요.');

    const home = dto.place === 'SHOP';
    const data = {
      place: dto.place,
      vendorName: home ? '' : (dto.vendorName ?? '').trim(),
      sentOn: home ? null : (toDateOnlyOrNull(dto.sentOn) ?? toDateOnly(todayKst())),
      backOn: home ? (toDateOnlyOrNull(dto.backOn) ?? toDateOnly(todayKst())) : null,
      memo: (dto.memo ?? '').trim(),
      updatedById: employeeId,
    };

    return this.prisma.vehicleWorkStage.upsert({
      where: { vehicleNumber: plate },
      create: { vehicleNumber: plate, ...data },
      update: data,
    });
  }

  /** 지금 나가 있는 차들 — 화면이 한 번에 받아 간다. */
  findWorkStages() {
    return this.prisma.vehicleWorkStage.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 3000,
      select: {
        vehicleNumber: true, place: true, vendorName: true,
        sentOn: true, backOn: true, memo: true, updatedAt: true,
        updatedBy: { select: { name: true } },
      },
    });
  }

}
