import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Injectable,
  Logger,
  Module,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import { Public } from '../auth/public.decorator';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { TenantClientRegistry } from '../tenants/tenant-client.registry';
import { currentTenantId, isPlatformOperator, runForTenant } from '../tenants/tenant-context';
import { decryptSecret } from '../common/secret.util';
import { assertVehicleEditor, canEditVehicles as canEditVehiclesFor } from '../auth/vehicle-editor';
import { RealtimeModule } from '../realtime/realtime.module';
import { InternalIntakeController } from './intake.controller';
// 단계 이름·목표 날수는 상품화 일정이 쥐고 있는 것을 그대로 쓴다. 여기 베껴 적으면
// 저쪽에서 단계를 하나 늘렸을 때 두 화면이 다른 말을 하게 된다.
import { PREP_STEPS, PREP_TARGET_DAYS } from '../prep-schedule/prep-schedule.module';

/**
 * 카비어(carvior.store) 파트너 API 연동.
 *
 * 두 방향이 있다.
 *   읽기 — 저쪽에서 성사된 계약을 가져와 수출 상담·매입 내역에 띄운다.
 *   쓰기 — 차를 보러 가기 전에 **카비어 평가사에게 검차를 맡긴다**(관리자만).
 *
 * 인증은 client_credentials 방식이다 — id/secret으로 1시간짜리 토큰을 받아 쓴다.
 * 열쇠는 .env에만 두고 저장소에는 넣지 않는다(프론트로도 내려보내지 않는다 —
 * 브라우저가 직접 부르면 열쇠가 그대로 드러난다. 그래서 서버가 대신 부른다).
 */

const TOKEN_PATH = '/api/v1/partner-api/oauth/token';

/**
 * 검차 접수 보조 API. 둘 다 카비어의 검차 신청 화면이 쓰는 공개 엔드포인트라
 * 토큰이 필요 없다 — 주문 전에 "이미 넣은 차인지", "그 날 갈 수 있는 평가사가
 * 있는지"를 먼저 확인하려고 쓴다. 확인 없이 주문하면 400/409를 받고 나서야 안다.
 */
const REQUEST_PATH = '/api/v1/external/request';

/**
 * 시세 조회용 공개 API. 카비어의 내 차 시세 조회 화면(/price)이 쓰는 것과 같다.
 * 파트너 열쇠가 필요 없어서 토큰 없이 부른다 — 열쇠가 없어도 시세는 볼 수 있다.
 *
 * 브라우저에서 직접 부르지 않고 서버가 대신 부르는 이유는 CORS다.
 * 저쪽은 자기 도메인에서 부르는 걸 전제로 열어둔 API라, 우리 화면에서 바로 치면 막힌다.
 */
const CAR_SPEC_PATH = '/api/v1/external/car-spec';

/**
 * 저쪽 검색은 적어 넣은 낱말이 **전부** 맞아야 결과를 준다.
 * 그래서 우리가 들고 있는 차명을 그대로 넣으면 대개 빈손으로 돌아온다 —
 * "르노(삼성) SM6", "아우디 A5(2세대) 40TDI quattro" 처럼 괄호와 모델 코드가 붙어 있다.
 *
 * 우리 표기와 저쪽 표기가 다른 것들. 사람이 고쳐 치게 하지 않고 여기서 맞춰준다.
 */
const SPELLING_VARIANTS: [RegExp, string][] = [
  [/산타페/g, '싼타페'],
  [/소나타/g, '쏘나타'],
  [/그렌[저져]/g, '그랜저'],
  [/액센트/g, '엑센트'], // 저쪽은 '엑센트'로 적는다
  // "올뉴 코란도"처럼 우리끼리 붙이는 세대 수식어. 저쪽 등급 이름에는 없다.
  [/(올\s*뉴|더\s*뉴|뉴)\s*/g, ''],
  [/르노\s*삼성|삼성\s*르노/g, '르노'],
];

/**
 * 찾아볼 이름 후보를 좁은 것부터 넓은 것 순으로 만든다.
 *
 * 넓은 쪽부터 찾으면 "K7" 하나로 온 등급이 다 나와서 어느 게 그 차인지 알 수 없다.
 * 좁은 쪽이 맞으면 그게 제일 정확하니 거기서 멈춘다.
 */
export function searchCandidates(name: string): string[] {
  const out: string[] = [];
  const add = (x: string) => {
    const t = x.split(/\s+/).filter(Boolean).join(' ');
    if (t && !out.includes(t)) out.push(t);
  };

  add(name);
  const spelled = SPELLING_VARIANTS.reduce((acc, [from, to]) => acc.replace(from, to), name);
  add(spelled);

  // 괄호 안은 우리끼리 쓰는 세대 표기라 저쪽엔 없다 — "(2세대)", "(삼성)"
  const bare = spelled.replace(/\([^)]*\)/g, ' ');
  add(bare);

  // 이름과 모델 코드를 붙여 적는 사람이 많다 — "벤츠C220", "티구안2.0", "봉고3".
  // 저쪽은 띄어 적어서 그대로는 안 잡힌다. 한글과 영문·숫자 사이를 벌려준다.
  const spaced = bare
    .replace(/([가-힣])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([가-힣])/g, '$1 $2');
  add(spaced);

  // 뒤에 붙은 트림·구동 표기부터 하나씩 떼어낸다 — 앞쪽이 차명일 가능성이 높다.
  const tokens = spaced.split(/\s+/).filter(Boolean);
  for (let i = tokens.length - 1; i > 0; i -= 1) add(tokens.slice(0, i).join(' '));

  // 그래도 없으면 낱말 하나씩. 긴 것부터 — "SM6" 가 "르노" 보다 좁다.
  for (const t of [...tokens].sort((a, b) => b.length - a.length)) add(t);

  // 저쪽을 열 번씩 두드리지 않는다. 여기까지 못 찾으면 사람이 고쳐 치는 게 빠르다.
  return out.slice(0, 7);
}

/** 차명 검색 결과 한 줄 — 제조사·모델·등급과 그 등급으로 올라온 매물 수 */
export interface CarSpec {
  manufacturer: string;
  model: string;
  badge: string;
  count: number;
}

/** 그 등급으로 올라온 매물 한 대 */
export interface CarListing {
  id: string;
  model: string;
  badge: string;
  year: string;
  mileage: number;
  fuel: string;
  /** 호가(만원) */
  priceManwon: number;
  thumbnailUrl: string | null;
}

export interface CarviorContract {
  id: number;
  carNumber: string;
  carModel: string;
  carOwner: string;
  dealerName: string;
  /** "2026-08-20 18:00" */
  preferredDateTime: string | null;
  contractWriter: string;
  vehicleTransferred: boolean;
  contractConfirmed: boolean;
  /** 만원 */
  contractDeposit: number | null;
  contractBalance: number | null;
  purchasePrice: number | null;
  /** 주행거리(km) */
  mileage: number | null;
  /** 차키 갯수 */
  keyCount: number | null;
  /**
   * 구전(만원). 전 딜러에게 주는 수수료라 저쪽 이름은 oldDealerFee 다.
   * 안 적힌 계약도 있어서(95건 중 79건) 없을 수 있다.
   */
  oldDealerFee?: number | null;
  status: string;
  createdAt: string;
  reportUrl: string | null;
}

/**
 * 검차를 맡길 때 보내는 것.
 *
 * 앞의 네 개는 없으면 저쪽에서 400이 온다 — 카비어 Booking 테이블에서 비울 수 없는
 * 칸이다. 나머지는 알면 보내고 모르면 비운다.
 */
export interface InspectionOrder {
  carNumber: string;
  /** 차가 있는 곳. 매입 전이면 차주 위치, 단지에 들어온 뒤면 단지 주소 */
  address: string;
  /** "2026-11-20 14:00" — availableSlots()로 고른 값을 그대로 보낸다 */
  preferredDateTime: string;
  /** 신청한 사람 번호 */
  contact: string;

  carModel?: string;
  detailAddress?: string;
  /** 리포트 완료 알림톡을 받을 사람. 안 보내면 신청자가 받는다. */
  dealerName?: string;
  dealerContact?: string;
  carOwner?: string;
  customerContact?: string;
  additionalMemo?: string;
}

/** 검차를 맡긴 직후 저쪽이 돌려주는 것 */
export interface InspectionOrderResult {
  /** 카비어 쪽 접수 번호. 나중에 상태를 맞춰 보는 열쇠다 */
  id: number;
  carNumber: string;
  status: string;
  statusLabel: string;
  /** 자동배정이 바로 붙으면 이름이 온다. 안 붙으면 없다(나중에 배정될 수 있다) */
  assignedDriverName: string | null;
  /**
   * true면 카비어에 우리 발주사 계정이 없어서 **평가사 배정이 건너뛰어진** 상태다.
   * 접수는 저장돼 있으니 카비어 담당자에게 계정 등록을 요청하면 이어진다.
   */
  needsPartnerSetup: boolean;
}

/** 맡긴 검차 한 건의 진행 상태 */
export interface CarviorInspection {
  id: number;
  carNumber: string;
  carModel: string | null;
  /** PENDING / ASSIGNED / CONFIRMED / COMPLETED / CANCELLED */
  status: string;
  /** 저쪽이 만들어 주는 한국어 상태 — 우리가 또 매핑하면 두 군데가 어긋난다 */
  statusLabel: string;
  preferredDateTime: string | null;
  /** 배정된 평가사 이름. 배정 전이면 없다 */
  assignedDriverName: string | null;
  dealerName: string | null;
  mileage: number | null;
  /** 진단이 끝나고 리포트가 올라오면 생긴다. 그 전에는 없다 */
  reportUrl: string | null;
  createdAt: string;
  updatedAt?: string;

  /*
    아래는 우리 화면을 그리려고 저쪽에 더 달라고 한 칸들이다. 옛 배포의 카비어는
    안 보내 주므로 전부 선택이다 — 없으면 화면에서 그 줄만 빠진다.
  */
  address?: string | null;
  detailAddress?: string | null;
  lat?: number | null;
  lng?: number | null;
  contact?: string | null;
  additionalMemo?: string | null;
  requestType?: 'PURCHASE_ESCORT' | 'REMOTE_INSPECTION' | null;
  /** 이 건으로 상사에 청구되는 금액(VAT 포함, 원) */
  billingAmount?: number | null;
  cancelledBySelf?: boolean;
}

/** 고객이 리포트 화면에서 남긴 후기. 우리는 읽기만 한다. */
export interface CarviorReview {
  id: number;
  bookingId: number;
  driverId: string | null;
  driverName: string | null;
  carNumber: string | null;
  carModel?: string | null;
  /** 1~5 */
  rating: number;
  comment: string | null;
  photoUrls?: string[] | null;
  createdAt: string;
}

/** 이 건에 보낼 수 있는 평가사. 연락처는 저쪽이 안 보낸다. */
export interface CarviorDriver {
  id: string;
  name: string;
  tier: string | null;
  /** 차가 있는 곳에서 몇 km 떨어져 있는지. 좌표가 없으면 null */
  km: number | null;
  /** 지금 일을 받는 상태인지 */
  isActive: boolean;
  /** 위치가 최근 것인지 — 오래된 위치로 거리를 믿으면 안 된다 */
  locationFresh: boolean;
  /** 담당 지역이 이 주소를 포함하는지 */
  regionMatch: boolean;
}

/** carvior.store 회원 조회 결과 — 저쪽이 내보내는 것만 담는다. */

/** 상사매물 한 줄 — 매물과 검차가 같은 모양이라야 화면이 한 표로 그린다. */
/** 주차관리가 쓰는 상태 글자 — 상사매물 줄에도 같은 말로 적는다. */
const PARKING_STATUS_KO: Record<string, string> = {
  DISPLAY: '전시중',
  SOLD: '판매완료',
  RESERVED: '예약중',
  MOVING: '이동중',
  REPAIR: '수정중',
};

/** 지금 어디 가 있나 — 화면에 적을 말. 서버는 코드로 들고 있다. */
const WORK_PLACE_KO: Record<string, string> = {
  SHOP: '우리 마당',
  DENT: '판금집',
  GARAGE: '공업사',
  POLISH: '광택집',
  PERFORMANCE: '성능점검',
  OTHER: '그 밖',
};

/** 상품화 일정에서 읽어 오는 칸만. */
type PrepRow = {
  vehicleNumber: string;
  intakeDate: Date;
  inspectedOn: Date | null;
  outsourcedOn: Date | null;
  photographedOn: Date | null;
  listedOn: Date | null;
};

/** 차량 작업 기록에서 읽어 오는 칸만. */
type WorkRow = {
  vehicleNumber: string;
  place: string;
  vendorName: string;
  sentOn: Date | null;
  memo: string;
};

/** 상품화가 어디까지 왔나 — 줄에 얹어 보낸다. */
export type CarviorShopPrep = {
  /** 끝낸 단계 수 */
  done: number;
  /** 단계가 모두 몇인가 — 화면이 점을 그 수만큼 찍는다 */
  total: number;
  /** 다음에 할 일. 다 끝났으면 없다 */
  next: string | null;
  /** 들어온 날부터 며칠 걸렸나(끝난 차는 매물 등록까지) */
  days: number;
  late: boolean;
};

/** 지금 어디 가 있나 — 줄에 얹어 보낸다. */
export type CarviorShopWork = {
  place: string;
  placeLabel: string;
  /** 나가 있는가 — 우리 마당이면 false */
  away: boolean;
  vendorName: string;
  sentOn: string | null;
  /** 며칠째 나가 있나 — 오래된 차가 눈에 띄어야 한다 */
  awayDays: number | null;
  memo: string;
};

/** 차량 관리(우리 DB)에서 읽어 오는 칸만. */
type OurVehicle = {
  id: string;
  vehicleNumber: string;
  vehicleModel: string;
  modelYear: string;
  mileage: number;
  fuel: string;
  priceManwon: number;
  soldDate: Date | null;
  prepared: boolean;
  advertised: boolean;
  brokered: boolean;
  createdAt: Date;
};

/** 한 장만 보일 때 어느 쪽을 보여줄까 — 앞모습이 차를 가장 잘 알아보게 한다. */
const OUR_PHOTO_ORDER = ['FRONT', 'LEFT', 'RIGHT', 'REAR', 'INTERIOR', 'DASH'] as const;

/** 주차장에 서 있는 자리 — 상사 DB 에서 붙인다(카비어는 이 값을 모른다) */
export type CarviorShopParking = {
  /** 주차 칸 id — 화면이 상태를 바꿀 때 쓴다 */
  id: string;
  lot: string;
  zone: string;
  slot: string;
  /** 화면에 그대로 적는 한 줄 — 예: "B4F-B05 9구역 앞" */
  where: string;
  /** 주차관리에서 매긴 상태 — 전시중·판매완료 등 */
  status: string;
};

export type CarviorShopRow = {
  /** 'ours' 는 카비어가 모르는 차 — 우리 차고(차량 관리)에만 있는 줄이다 */
  kind: 'item' | 'booking' | 'ours';
  /** 카비어 건은 숫자, 우리 차고 차는 cuid */
  id: number | string;
  carNumber: string | null;
  title: string | null;
  memo: string | null;
  accident: boolean;
  hasReport: boolean;
  inspectedAt: string | null;
  year: string | null;
  mileage: number | null;
  fuel: string | null;
  transmission: string | null;
  color: string | null;
  price: number | null;
  photo: string | null;
  ownerName: string | null;
  ownerPhone: string | null;
  status: string | null;
  saleStage: string | null;
  selfRegistered: boolean;
  at: string | null;
  /** 검차에만 있는 것 */
  visitAt?: string | null;
  driver?: string | null;
  requestType?: string;
  /** 차량 판매 상태 — 'LISTED' 면 스마트옥션에 이미 올라가 있다 */
  saleStatus?: string | null;
  /** 우리 주차장 어디에 서 있나 — 못 찾으면 없다 */
  parking?: CarviorShopParking;
  /** 상품화가 어디까지 왔나 — 상품화 일정에 줄이 있을 때만 */
  prep?: CarviorShopPrep;
  /** 지금 어디 가 있나 — 누가 찍어 둔 차만 */
  work?: CarviorShopWork;
};

export type CarviorShopItems = {
  ok: boolean;
  /** 이 사람이 사업자등록번호를 적을 수 있는가 — 화면이 입력칸을 띄울지 가른다. */
  canEdit: boolean;
  /**
   * 차량 정보를 고칠 수 있는가 — 화면이 보기 전용으로 열지 가른다.
   *
   * 화면이 직급 글자를 다시 읽지 않게 서버가 셈해서 보낸다. 두 곳에서 같은 규칙을
   * 세면 한쪽만 고쳐지는 날이 오고, 그날 화면과 서버가 다른 말을 한다.
   */
  canEditVehicles?: boolean;
  /** 왜 비었는지 — 화면이 안내 문구를 고르는 데 쓴다 */
  reason?: 'no-lookup-key' | 'no-tenant' | 'no-biz-number' | 'refused' | 'unreachable';
  bizNumber: string;
  /** 이 날짜 뒤의 건만 담겨 있다 — 화면이 "언제부터"를 밝히는 데 쓴다 */
  since?: string;
  /** 한 달치를 볼 때의 끝 날짜. 없으면 "그 뒤로 전부" 다 */
  until?: string | null;
  members: { id: number; name: string }[];
  rows: CarviorShopRow[];
};


/** 우리 상사로 온 소속 신청 한 줄. */
export type CarviorShopApplicant = {
  id: number;
  name: string | null;
  phone: string | null;
  email: string | null;
  companyName: string | null;
  createdAt: string | null;
};

export interface CarviorUserLookup {
  found: boolean;
  /** carvior 회원번호 — 표로 넘어오신 분을 가리는 열쇠(`CARVIOR:<번호>`). */
  userId?: number;
  name?: string;
  phone?: string;
  /** 딜러 신청 때 적으신 상호. 사업자등록번호가 없을 때 쓰는 열쇠다. */
  companyName?: string;
  /**
   * 사업자등록번호 — 어느 상사 사람인지 가리는 **첫 번째** 열쇠.
   * 적혀 있으면 상호보다 먼저 본다. 모양(하이픈)은 맞춰 주지 않으니 쓰는 쪽에서 깎는다.
   */
  businessNumber?: string;
  /** 'none' | 'pending' | 'approved' | 'rejected' */
  dealerStatus?: string;
  role?: string;
}

@Injectable()
export class CarviorService {
  private readonly logger = new Logger(CarviorService.name);

  private readonly baseUrl: string;

  /** 공개 안내용 — 열쇠 없이 부르는 carvior 공개 API 주소. */
  get baseUrlForPromo(): string {
    return this.baseUrl;
  }
  private readonly partner: string;
  private readonly clientId: string;
  private readonly clientSecret: string;

  /** 회원 조회용 내부 열쇠 — 계약·검차용 clientId/Secret 와는 다른 값이다. */
  private readonly lookupKey: string;

  /**
   * 받아둔 토큰. 1시간짜리라 매번 새로 받으면 호출이 두 배가 된다.
   *
   * ⚠ **열쇠(clientId)마다 따로** 들고 있어야 한다. 전에는 전역 하나였는데, 상사마다
   *   열쇠가 갈리는 지금 그대로 두면 상사 A 가 받아 둔 토큰으로 상사 B 의 요청을
   *   보내게 된다 — 저쪽 가드는 토큰 주인과 경로의 상사가 같은지만 보므로, 그러면
   *   B 의 경로에 A 토큰이 붙어 403 이 나거나(운 나쁘면) A 자료가 돌아온다.
   */
  private readonly tokens = new Map<string, { value: string; expiresAt: number }>();

  constructor(
    config: ConfigService,
    private readonly control: ControlPrismaService,
    private readonly tenants: TenantClientRegistry,
    // 전 상사 기록을 모을 때 상사 DB 를 직접 읽는다(문맥을 갈아 끼우면 연결도 따라간다)
    private readonly prisma: PrismaService,
  ) {
    this.baseUrl = config.get<string>('CARVIOR_BASE_URL', 'https://carvior.store');
    this.partner = config.get<string>('CARVIOR_PARTNER', 'anyone-motors');
    this.clientId = config.get<string>('CARVIOR_CLIENT_ID', '');
    this.clientSecret = config.get<string>('CARVIOR_CLIENT_SECRET', '');
    this.lookupKey = config.get<string>('CARVIOR_LOOKUP_KEY', '').trim();
  }

  /**
   * 발주사 패널(카비어 대시보드) 입장표를 받아 온다.
   *
   * 상사마다 carvior 에 발주사 계정이 하나씩 있고, 그 계정의 눈으로 대시보드를
   * 열어 주는 것이 목적이다. 상사 코드는 **여기서 읽는다** — 브라우저가 보낸 값을
   * 넘기면 아무 상사나 적어 넣고 남의 패널을 열 수 있다.
   *
   * 표는 90초짜리다. 길게 두면 주소에 실려 돌아다니는 동안 살아 있게 된다.
   */
  async panelTicket(): Promise<{ ok: boolean; token?: string; reason?: string; baseUrl: string }> {
    // 연동이 안 열린 상사면 여기서 503 이 난다 — 노란 배너와 같은 이유다.
    const c = await this.creds();

    if (!this.lookupKey) {
      this.logger.warn('CARVIOR_LOOKUP_KEY 가 없습니다 — 발주사 패널을 열 수 없습니다.');
      return { ok: false, reason: 'no-lookup-key', baseUrl: this.baseUrl };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/panel-ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-key': this.lookupKey },
        body: JSON.stringify({ company: c.partner }),
      });
      if (!res.ok) return { ok: false, reason: `carvior-${res.status}`, baseUrl: this.baseUrl };

      const data = (await res.json()) as { ok?: boolean; token?: string; reason?: string };
      if (!data?.ok || !data.token) {
        return { ok: false, reason: data?.reason ?? 'unknown', baseUrl: this.baseUrl };
      }
      return { ok: true, token: data.token, baseUrl: this.baseUrl };
    } catch (e) {
      this.logger.warn(`발주사 패널 표를 받지 못했습니다: ${(e as Error)?.message}`);
      return { ok: false, reason: 'network', baseUrl: this.baseUrl };
    }
  }

  /**
   * 지금 이 상사가 **어느 발주사 코드로** 카비어를 보고 있는가.
   *
   * creds() 와 같은 차례로 고르되 **던지지 않는다.** 화면 머리에 한 줄 적어 주려고
   * 쓰는 것이라, 연동이 안 열린 상사에서도 "아직 안 열렸다"를 말해 줘야 한다.
   *
   * 이 한 줄이 필요한 이유 — 상사 줄에 열쇠가 없으면 .env 열쇠로 떨어지는데, 그때
   * 보이는 것은 **.env 주인(애니원)의 검차 목록**이다. 화면에 아무 표시가 없으면
   * 자기 상사 자료인 줄 알고 본다.
   */
  async whoami(): Promise<{ partner: string | null; shopName: string | null; source: 'tenant' | 'env' | 'none' }> {
    const tenantId = currentTenantId();
    if (tenantId == null) {
      return { partner: this.enabled ? this.partner : null, shopName: null, source: this.enabled ? 'env' : 'none' };
    }
    const tenant = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { code: true, name: true, carviorClientId: true, carviorClientSecret: true },
    });
    if (tenant?.carviorClientId && tenant.carviorClientSecret) {
      return { partner: tenant.code, shopName: tenant.name, source: 'tenant' };
    }
    const ownsEnvKey = tenant?.code === this.partner || this.tenants.singleTenant();
    if (ownsEnvKey && this.enabled) {
      return { partner: this.partner, shopName: tenant?.name ?? null, source: 'env' };
    }
    return { partner: null, shopName: tenant?.name ?? null, source: 'none' };
  }

  /** .env 에 열쇠가 있는지 — 상사 줄에 열쇠가 없을 때 기댈 곳이 있는가. */
  get enabled(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  /**
   * 이 요청이 쓸 열쇠를 고른다 — **파트너 API 를 부르는 모든 자리가 여기를 지난다.**
   *
   * 고르는 차례:
   *   ① 상사 줄에 열쇠가 적혀 있으면 그것. (상사를 열 때 발급받아 넣는다)
   *   ② 없으면 .env 열쇠 — 단, 그 상사가 .env 의 주인일 때만.
   *      주인인지 보는 기준 두 가지: 상사 코드가 CARVIOR_PARTNER 와 같거나,
   *      아직 상사가 하나뿐이거나. 뒤쪽은 애니원 호환용이다 — 애니원 code 가
   *      CARVIOR_PARTNER 와 글자가 달라도 지금 도는 매입 관리를 끊지 않는다.
   *   ③ 둘 다 아니면 **막는다.** 여기서 안 막으면 그 상사가 남의 검차 목록을 보고,
   *      검차를 맡기면 남의 앞으로 진단비가 올라간다.
   */
  private async creds(): Promise<{ partner: string; clientId: string; clientSecret: string }> {
    const tenantId = currentTenantId();

    // 요청 밖(주기 작업 등)은 상사를 모른다 — .env 로만 돈다.
    if (tenantId == null) {
      if (!this.enabled) throw this.notConfigured();
      return { partner: this.partner, clientId: this.clientId, clientSecret: this.clientSecret };
    }

    const tenant = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { code: true, name: true, carviorClientId: true, carviorClientSecret: true },
    });

    if (tenant?.carviorClientId && tenant.carviorClientSecret) {
      try {
        return {
          partner: tenant.code,
          clientId: tenant.carviorClientId,
          clientSecret: decryptSecret(tenant.carviorClientSecret),
        };
      } catch (e) {
        // BIZ_SECRET_KEY 가 바뀌었거나 값이 상했다. 못 푼 걸 조용히 .env 로 넘기면
        // 남의 열쇠로 부르게 되므로 여기서 멈춘다.
        this.logger.error(`${tenant.code} 의 카비어 시크릿을 풀지 못했습니다: ${(e as Error).message}`);
        throw new ServiceUnavailableException(
          `${tenant.name} 의 카비어 열쇠를 읽지 못했습니다. 카비어 담당자에게 재발급을 요청해 주세요.`,
        );
      }
    }

    const ownsEnvKey = tenant?.code === this.partner || this.tenants.singleTenant();
    if (ownsEnvKey) {
      if (!this.enabled) throw this.notConfigured();
      return { partner: this.partner, clientId: this.clientId, clientSecret: this.clientSecret };
    }

    this.logger.warn(`카비어 검차 거절 — 상사 ${tenant?.code ?? tenantId} 에 발급된 열쇠가 없습니다.`);
    throw new ServiceUnavailableException(
      `${tenant?.name ?? '이 상사'}는 아직 카비어 검차 연동이 열려 있지 않습니다. ` +
        '카비어 담당자에게 발주사 계정 개설을 요청해 주세요.',
    );
  }

  private notConfigured(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      '카비어 연동이 설정되지 않았습니다. 서버 .env의 CARVIOR_CLIENT_ID/SECRET을 확인해 주세요.',
    );
  }


  /**
   * 이 소셜 계정이 carvior.store 에 있는 사람인지 물어본다.
   *
   * 상사 직원분들 상당수가 이미 저쪽에 가입해 딜러 신청까지 해 두셨다. 그분들께
   * 여기서 아이디를 또 만들게 하고 대표님 승인까지 기다리게 할 이유가 없다 —
   * 카카오로 들어오시면 신원을 확인해 소속이 맞으면 바로 넣어 드린다.
   *
   * ⚠ 못 찾았을 때와 **물어보지 못했을 때**를 구분해서 돌려준다. 저쪽이 잠깐 죽은 걸
   *   "모르는 사람"으로 치면, 이미 소속이 등록된 분이 조용히 신청 대기로 떨어진다.
   *   null = 물어보지 못함, { found: false } = 저쪽에 없는 사람.
   */
  async lookupUser(provider: string, providerId: string): Promise<CarviorUserLookup | null> {
    // 열쇠가 없으면 연동만 꺼둔다. 가입 자체는 기존 길(대표님 승인)로 그대로 된다.
    if (!this.lookupKey) return null;

    const params = new URLSearchParams({ provider, providerId });
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/user-lookup?${params}`, {
        headers: { 'x-internal-key': this.lookupKey },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.logger.warn(`carvior 회원 조회가 거절됐습니다(${res.status}).`);
        return null;
      }
      return (await res.json()) as CarviorUserLookup;
    } catch (e) {
      this.logger.warn(`carvior 에 회원을 물어보지 못했습니다: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * carvior.store 에서 끊어 준 표가 진짜인지 묻고, 누구인지 받아 온다.
   *
   * 표를 여기서 직접 열어 보지 않는다. 비밀키가 저쪽 것이라 가져와야 하는데,
   * 그러면 두 서버가 같은 비밀키를 들고 있게 되고 한쪽이 새면 양쪽이 샌다.
   * 묻는 쪽이 느려도 로그인할 때 한 번뿐이다.
   */
  async verifyHandoff(token: string): Promise<CarviorUserLookup | null> {
    if (!this.lookupKey) return null;

    const params = new URLSearchParams({ token });
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/handoff-verify?${params}`, {
        headers: { 'x-internal-key': this.lookupKey },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.logger.warn(`carvior 표 확인이 거절됐습니다(${res.status}).`);
        return null;
      }
      return (await res.json()) as CarviorUserLookup;
    } catch (e) {
      this.logger.warn(`carvior 에 표를 확인하지 못했습니다: ${(e as Error).message}`);
      return null;
    }
  }

  async findContracts(): Promise<CarviorContract[]> {
    const c = await this.creds();
    // 토큰이 만료 직전이면 미리 새로 받는다. 401을 받고 나서 재시도하면 그만큼 느려진다.
    const res = await this.get(`/api/v1/partner-api/${c.partner}/completed-contracts`, c);
    const body = (await res.json()) as { data?: CarviorContract[] };
    return body.data ?? [];
  }

  /**
   * 차명으로 등급을 찾는다.
   *
   * 적어 넣은 이름 그대로 못 찾으면 낱말을 줄여가며 다시 찾는다. 무엇으로 찾았는지
   * 같이 돌려주는 이유: 이름을 바꿔 찾은 걸 모르면 엉뚱한 차 등급을 고르게 된다.
   */
  async searchSpecs(q: string): Promise<{ query: string; specs: CarSpec[] }> {
    for (const candidate of searchCandidates(q)) {
      const specs = await this.publicGet<CarSpec>(`${CAR_SPEC_PATH}/search`, { q: candidate });
      if (specs.length > 0) return { query: candidate, specs };
    }
    return { query: q.trim(), specs: [] };
  }

  /** 고른 등급으로 올라와 있는 매물 — 시세 곡선을 그리는 재료다. */
  async findListings(manufacturer: string, model: string, badge: string): Promise<CarListing[]> {
    return this.publicGet<CarListing>(`${CAR_SPEC_PATH}/listings`, { manufacturer, model, badge });
  }

  /**
   * 검차를 맡긴다.
   *
   * 접수는 저쪽에서 전부 처리한다 — 평가사 자동배정, 평가사 알림, 좌표, 묶음,
   * 관리자 알림톡까지. 우리는 보내고 결과만 받는다.
   */
  async requestInspection(order: InspectionOrder): Promise<InspectionOrderResult> {
    const c = await this.creds();
    const res = await this.send('POST', `/api/v1/partner-api/${c.partner}/inspection-request`, order, c);
    return (await res.json()) as InspectionOrderResult;
  }

  /** 맡긴 검차들의 진행 상태. 리포트가 올라오면 reportUrl이 같이 온다. */
  /**
   * 전 상사를 가로질러 돈다 — **카비어 운영자만**.
   *
   * 상사마다 DB 가 갈려 있고 카비어 열쇠도 따로라, 한 번에 긁어 올 자리가 없다.
   * 상사 수만큼 돈다. 지금은 몇 곳이라 괜찮지만, 수십 곳이 되면 한 번에 다 부르지
   * 말고 화면에서 나눠 받아야 한다.
   *
   * 한 상사가 실패해도 나머지는 돌려준다. 열쇠를 아직 안 받은 상사가 섞여 있는 게
   * 정상이라, 하나 때문에 전부 안 보이면 쓸 수가 없다 — 대신 어디가 실패했는지
   * 같이 실어 보낸다. 조용히 빠지면 "왜 저 상사만 없지"를 아무도 못 푼다.
   */
  private async acrossTenants<T>(
    fn: () => Promise<T[]>,
  ): Promise<{ rows: (T & { shopCode: string; shopName: string })[]; failed: { code: string; name: string; reason: string }[] }> {
    if (!isPlatformOperator()) {
      throw new ForbiddenException('카비어 운영자만 전 상사를 볼 수 있습니다.');
    }
    const shops = await this.control.tenant.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true },
      orderBy: { id: 'asc' },
    });

    const rows: (T & { shopCode: string; shopName: string })[] = [];
    const failed: { code: string; name: string; reason: string }[] = [];

    const done = await Promise.all(
      shops.map((t) =>
        // 문맥을 그 상사로 갈아 끼우면 DB 연결도 카비어 열쇠도 같이 따라간다
        runForTenant(t.id, fn).then(
          (got) => ({ t, got, err: null as string | null }),
          (e: unknown) => ({ t, got: [] as T[], err: e instanceof Error ? e.message : '알 수 없는 까닭' }),
        ),
      ),
    );
    for (const { t, got, err } of done) {
      if (err) failed.push({ code: t.code, name: t.name, reason: err });
      for (const r of got) rows.push({ ...r, shopCode: t.code, shopName: t.name });
    }
    return { rows, failed };
  }

  /** 전 상사 검차 — 카비어 운영자만. */
  async findAllInspections(limit = 100) {
    return this.acrossTenants(() => this.findInspections(limit));
  }

  /** 전 상사 평가사 기록 — 우리 DB 에 적은 문제 제기. 카비어 운영자만. */
  async findAllClaims() {
    return this.acrossTenants(() =>
      this.prisma.inspectionClaim.findMany({
        orderBy: { createdAt: 'desc' },
        include: { createdBy: { select: { name: true, position: true } } },
      }),
    );
  }

  /** 전 상사 고객 후기. 카비어 운영자만. */
  async findAllReviews() {
    return this.acrossTenants(() => this.findReviews());
  }

  /** 전 상사가 빼 둔 평가사. 카비어 운영자만. */
  async findAllExcluded() {
    return this.acrossTenants(() =>
      this.prisma.excludedDriver.findMany({
        orderBy: { createdAt: 'desc' },
        include: { createdBy: { select: { name: true } } },
      }),
    );
  }

  /**
   * 우리 상사 사람이 carvior.store 에 올린 매물과 거기서 신청한 검차.
   *
   * 검차 목록(findInspections)과는 모으는 기준이 아예 다르다. 저쪽은 발주사 코드로
   * 긁어서 **비즈에서 넣은 건만** 걸리고, 직원이 carvior.store 앱에서 직접 올린
   * 매물·신청은 하나도 안 보였다. 여기서는 **승인된 소속**으로 모은다.
   *
   * ⚠ 사업자등록번호는 반드시 우리 테넌트 칸에서 읽는다. 브라우저가 보낸 값을 그대로
   *   넘기면 아무 번호나 적어 넣고 남의 상사 매물을 통째로 볼 수 있다.
   */
  async shopItems(user: AuthUser | undefined, limit = 300, since?: string, until?: string): Promise<CarviorShopItems> {
    // 번호를 적을 수 있는 사람인지는 결과와 상관없이 늘 내려 준다 — 안 그러면
    // 번호가 없을 때(바로 그때 적어야 하는데) 입력칸이 안 뜬다.
    const canEdit = isPlatformOperator();
    // 고칠 수 있는지도 결과와 상관없이 늘 내려 준다 — 목록이 비어도 화면은 "보기
    // 전용입니다" 를 적어야 한다. 안 그러면 왜 단추가 없는지 알 길이 없다.
    const canEditVehicles = canEditVehiclesFor(user);

    if (!this.lookupKey) {
      return { ok: false, canEdit, canEditVehicles, reason: 'no-lookup-key', bizNumber: '', members: [], rows: [] };
    }

    const tenantId = currentTenantId();
    if (tenantId == null) {
      return { ok: false, canEdit, canEditVehicles, reason: 'no-tenant', bizNumber: '', members: [], rows: [] };
    }

    const tenant = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { carviorBizNumber: true },
    });
    const bizNumber = (tenant?.carviorBizNumber ?? '').replace(/[^0-9]/g, '');

    // 번호를 아직 안 적은 상사다. 빈 값으로 물어보면 저쪽이 빈 결과를 주지만,
    // 화면에서 "왜 비었는지"를 말해 주려면 여기서 갈라야 한다.
    if (bizNumber.length < 10) {
      return { ok: false, canEdit, canEditVehicles, reason: 'no-biz-number', bizNumber: '', members: [], rows: [] };
    }

    const params = new URLSearchParams({ bizNumber, limit: String(limit) });
    // 날짜 모양일 때만 넘긴다 — 아무 글자나 실어 보내면 저쪽이 기본값으로 되돌린다
    if (since && /^\d{4}-\d{2}-\d{2}$/.test(since)) params.set('since', since);
    if (until && /^\d{4}-\d{2}-\d{2}$/.test(until)) params.set('until', until);
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/shop-items?${params}`, {
        headers: { 'x-internal-key': this.lookupKey },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`carvior 상사매물 조회가 거절됐습니다(${res.status}).`);
        return { ok: false, canEdit, canEditVehicles, reason: 'refused', bizNumber, members: [], rows: [] };
      }
      const body = (await res.json()) as Omit<CarviorShopItems, 'ok' | 'canEdit' | 'reason'>;
      const rows = await this.withStages(
        await this.withParking(await this.withOurVehicles(body.rows ?? [], body.since, body.until)),
      );
      return { ok: true, canEdit, canEditVehicles, bizNumber, since: body.since, until: body.until, members: body.members ?? [], rows };
    } catch (e) {
      this.logger.warn(`carvior 에 상사매물을 묻지 못했습니다: ${(e as Error).message}`);
      return { ok: false, canEdit, canEditVehicles, reason: 'unreachable', bizNumber, members: [], rows: [] };
    }
  }

  /**
   * 이 상사의 사업자등록번호를 적는다 — **카비어 운영자만.**
   *
   * ⚠ 대표님께 열어 주면 안 된다. 이 번호가 곧 "우리 상사 사람"을 가리는 열쇠라,
   *   남의 상사 번호를 적어 넣으면 그 상사 직원들이 올린 차가 통째로 보인다.
   *   상호(carviorCompany)를 운영자만 적게 해 둔 것과 같은 까닭이다.
   *
   * 지우는 것도 열어 둔다(빈 값). 잘못 적었을 때 되돌릴 길이 없으면, 틀린 번호로
   * 남의 매물이 보이는 채로 고쳐 주기를 기다리게 된다.
   */
  async setShopBizNumber(raw: string): Promise<{ bizNumber: string }> {
    if (!isPlatformOperator()) {
      throw new ForbiddenException('카비어 운영자만 사업자등록번호를 등록할 수 있습니다.');
    }
    const tenantId = currentTenantId();
    if (tenantId == null) {
      throw new ForbiddenException('상사를 확인하지 못했습니다. 다시 로그인해 주세요.');
    }

    const digits = (raw ?? '').replace(/[^0-9]/g, '');
    // 덜 친 번호를 받아 두면 그 번호로 또 다른 덜 친 번호와 맞아 버린다.
    if (digits && digits.length !== 10) {
      throw new BadRequestException('사업자등록번호는 숫자 10자리입니다. (예: 123-45-67890)');
    }

    /*
      같은 번호를 쓰는 다른 상사가 있으면 막는다.

      한 사업자등록번호에 상사가 둘이면 양쪽이 서로의 매물을 보게 된다. 지점을 따로
      연 경우가 실제로 있을 수 있지만, 그때는 자료를 섞어도 되는지 사람이 판단할 일이지
      번호가 같다는 이유로 조용히 터지는 자리가 아니다.
    */
    if (digits) {
      const clash = await this.control.tenant.findFirst({
        where: { carviorBizNumber: digits, id: { not: tenantId } },
        select: { name: true },
      });
      if (clash) {
        throw new BadRequestException(
          `같은 사업자등록번호가 이미 "${clash.name}" 에 등록돼 있습니다. 카비어 담당자와 확인해 주세요.`,
        );
      }
    }

    await this.control.tenant.update({
      where: { id: tenantId },
      data: { carviorBizNumber: digits || null },
    });
    this.logger.log(`상사 ${tenantId} 사업자등록번호를 ${digits ? '등록' : '지움'}했습니다.`);
    return { bizNumber: digits };
  }

  /**
   * 우리 상사 사업자등록번호 — 소속 신청을 다루는 자리에서 공통으로 쓴다.
   *
   * ⚠ 늘 테넌트에서 읽는다. 브라우저가 보낸 번호를 그대로 쓰면 아무 번호나 적어 넣고
   *   남의 상사 신청자 명단을 꺼내 보거나, 그 사람을 자기 밑으로 끌어올 수 있다.
   */
  /**
   * 상사매물 줄마다 "우리 주차장 어디" 를 붙인다.
   *
   * 카비어는 이 상사 주차장을 모른다 — 자리를 아는 쪽은 비즈뿐이라, 카비어에서
   * 받아 온 줄에 여기서 얹는다. 맞추는 열쇠는 차량번호 하나다.
   *
   * 번호는 적는 사람마다 모양이 다르다(공백·하이픈). 그래서 DB 에 `in` 으로 묻지
   * 않고 서 있는 차를 한 번에 읽어서 숫자·글자만 남긴 값으로 맞춘다. 한 상사
   * 주차장이 수천 칸이 될 일은 없으니 이 편이 빠지는 게 없다.
   *
   * 못 찾으면 그냥 없는 채로 둔다 — 주차 모듈을 안 쓰는 상사도 있고, 주차장에
   * 없다고 해서 매물이 아닌 것은 아니다.
   */
  private async withParking(rows: CarviorShopRow[]): Promise<CarviorShopRow[]> {
    const wanted = new Set<string>();
    for (const r of rows) {
      const k = CarviorService.plateKey(r.carNumber);
      if (k) wanted.add(k);
    }
    if (!wanted.size) return rows;

    let parked: { id: string; lot: string; zone: string; slot: string; vehicleNumber: string; status: string }[];
    try {
      parked = await this.prisma.parkingVehicle.findMany({
        select: { id: true, lot: true, zone: true, slot: true, vehicleNumber: true, status: true },
        take: 5000,
      });
    } catch (e) {
      // 주차 모듈을 안 쓰는 상사라면 여기서 멈출 이유가 없다 — 자리만 비우고 간다
      this.logger.warn(`주차 자리를 못 읽었습니다: ${(e as Error).message}`);
      return rows;
    }

    const byPlate = new Map<string, CarviorShopParking>();
    for (const p of parked) {
      const k = CarviorService.plateKey(p.vehicleNumber);
      if (!k || !wanted.has(k) || byPlate.has(k)) continue;
      byPlate.set(k, {
        id: p.id,
        lot: p.lot,
        zone: p.zone,
        slot: p.slot,
        where: [p.lot, p.zone, p.slot].filter(Boolean).join(' '),
        status: PARKING_STATUS_KO[p.status] ?? p.status,
      });
    }
    if (!byPlate.size) return rows;

    return rows.map((r) => {
      const k = CarviorService.plateKey(r.carNumber);
      const hit = k ? byPlate.get(k) : undefined;
      return hit ? { ...r, parking: hit } : r;
    });
  }

  /**
   * 우리 차고에 있는 차를 줄로 세운다 — 전체매물.
   *
   * 상사매물은 **카비어가 아는 차**만 담긴다(매물로 올렸거나 검차를 맡긴 차). 그런데
   * 상사에 서 있는 차는 그보다 많다. 매입해서 들여놓고 아직 아무것도 안 한 차가 제일
   * 많고, 바로 그 차들이 평가사를 불러야 할 차다. 차량 관리(우리 DB)에서 긁어
   * 카비어에 없는 번호만 줄로 만든다.
   *
   * 번호가 겹치는 차는 줄을 새로 만들지 않고 카비어 줄의 **빈 칸만** 채운다. 카비어는
   * 연식·주행·연료를 모르는데(진단 리포트에만 있다) 우리 DB 에는 매입할 때 적어 둔
   * 값이 있다. 카모두 칸이 비어 보이던 까닭이 이것이다.
   *
   * ⚠ 카비어 값을 덮어쓰지 않는다. 저쪽 값은 진단한 사람이 차를 보고 적은 것이고
   *   우리 값은 매입 서류에서 옮겨 적은 것이라, 둘이 다르면 저쪽이 맞다.
   */
  private async withOurVehicles(rows: CarviorShopRow[], since?: string, until?: string | null): Promise<CarviorShopRow[]> {
    let cars: OurVehicle[];
    try {
      cars = await this.prisma.managedVehicle.findMany({
        select: {
          id: true,
          vehicleNumber: true,
          vehicleModel: true,
          modelYear: true,
          mileage: true,
          fuel: true,
          priceManwon: true,
          soldDate: true,
          prepared: true,
          advertised: true,
          brokered: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 3000,
      });
    } catch (e) {
      // 차량 관리를 안 쓰는 상사도 있다 — 카비어에서 온 줄만 그대로 보낸다
      this.logger.warn(`우리 차고를 못 읽었습니다: ${(e as Error).message}`);
      return rows;
    }
    if (!cars.length) return rows;

    const fromCarvior = new Set<string>();
    for (const r of rows) {
      const k = CarviorService.plateKey(r.carNumber);
      if (k) fromCarvior.add(k);
    }

    // 같은 번호가 두 줄이면 최근에 들어온 것만 — 번호는 유일하지만 공백·하이픈이
    // 섞인 옛 줄이 남아 있을 수 있다.
    const facts = new Map<string, OurVehicle>();
    const ours: OurVehicle[] = [];
    for (const c of cars) {
      const k = CarviorService.plateKey(c.vehicleNumber);
      if (!k || facts.has(k)) continue;
      facts.set(k, c);
      if (fromCarvior.has(k)) continue;
      if (until ? !CarviorService.cameInWindow(c, since, until) : CarviorService.soldBefore(c, since)) continue;
      ours.push(c);
    }

    const photos = ours.length ? await this.ourPhotos() : new Map<string, string>();

    const filled = rows.map((r) => {
      const k = CarviorService.plateKey(r.carNumber);
      const c = k ? facts.get(k) : undefined;
      if (!c) return r;
      return {
        ...r,
        title: r.title || c.vehicleModel || null,
        year: r.year || c.modelYear || null,
        mileage: r.mileage ?? (c.mileage > 0 ? c.mileage : null),
        fuel: r.fuel || c.fuel || null,
        price: r.price ?? (c.priceManwon > 0 ? c.priceManwon : null),
      };
    });

    const made = ours.map((c) => CarviorService.ourRow(c, photos));
    // 날짜 내림차순 — 우리 차가 카비어 줄 사이사이에 끼어야 "언제 들어온 차"로 읽힌다
    return [...filled, ...made].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
  }

  /**
   * 이미 넘긴 차인가 — 그것도 기간 밖으로 넘긴 차인가.
   *
   * 아직 안 판 차는 날짜로 자르지 않는다. 전체매물은 "지금 마당에 서 있는 차"를
   * 보는 자리라, 재작년에 들여온 차라도 아직 서 있으면 오늘의 일이다. 반대로 넘긴
   * 차는 기록이지, 오늘 볼 것이 아니다 — 몇 해치가 딸려 오면 서 있는 차가 묻힌다.
   *
   * 그래서 자르는 것은 **판 차뿐이고**, 자르는 기준은 넘긴 날이다(줄을 적은 날이
   * 아니다 — 묶음으로 옮겨 적은 상사는 그 날짜가 다 같아서 기준이 못 된다).
   */
  /**
   * 그 달에 들어온 차인가 — 한 달치를 볼 때만 쓴다.
   *
   * 달을 고르신 순간 뜻이 바뀐다. 평소에는 "지금 서 있는 차" 를 보는 자리라 들어온
   * 날을 안 따지지만, 12월을 고르셨으면 12월에 들어온 차를 보시려는 것이다 —
   * 11월에 들어와 아직 서 있는 차까지 끼면 그건 12월치가 아니다.
   */
  private static cameInWindow(c: OurVehicle, since: string | undefined, until: string): boolean {
    const day = c.createdAt.toISOString().slice(0, 10);
    if (since && /^\d{4}-\d{2}-\d{2}$/.test(since) && day < since) return false;
    return !(/^\d{4}-\d{2}-\d{2}$/.test(until) && day > until);
  }

  private static soldBefore(c: OurVehicle, since?: string): boolean {
    if (!c.soldDate) return false;
    if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return false;
    return c.soldDate.toISOString().slice(0, 10) < since;
  }

  /** 차량 관리 차 한 대를 상사매물 줄 모양으로 옮긴다. */
  private static ourRow(c: OurVehicle, photos: Map<string, string>): CarviorShopRow {
    const k = CarviorService.plateKey(c.vehicleNumber);
    const status = c.soldDate
      ? 'sold'
      : c.advertised
        ? 'advertised'
        : c.prepared
          ? 'prepared'
          : 'stock';
    return {
      kind: 'ours',
      id: c.id,
      carNumber: c.vehicleNumber,
      title: c.vehicleModel || null,
      // 알선차는 우리가 사온 차가 아니다. 집계에서 빼는 차라 줄에도 적어 둔다.
      memo: c.brokered ? '알선차 — 우리가 사온 차가 아닙니다' : null,
      accident: false,
      // 카비어에 올린 적이 없는 차라 진단 리포트는 당연히 없다 — 그래서 평가사를 부른다
      hasReport: false,
      inspectedAt: null,
      year: c.modelYear || null,
      mileage: c.mileage > 0 ? c.mileage : null,
      fuel: c.fuel || null,
      transmission: null,
      color: null,
      // 차량 관리는 만원 단위로 적는다 — store_items 와 같아서 그대로 둔다
      price: c.priceManwon > 0 ? c.priceManwon : null,
      photo: (k && photos.get(k)) || null,
      ownerName: null,
      ownerPhone: null,
      status,
      saleStage: null,
      selfRegistered: false,
      at: c.createdAt.toISOString(),
    };
  }

  /**
   * 우리 사진첩에서 차마다 한 장 — 앞모습 먼저.
   *
   * "상사별로 이런 건 사진이 왜 없어?" 를 들었던 자리다. 카비어에 올린 적 없는 차는
   * 저쪽에 사진이 있을 수가 없는데, 우리 사진첩에는 매입할 때 찍어 둔 것이 있다.
   *
   * 가장 최근에 찍은 묶음부터 본다. 그 묶음이 비어 있으면(묶음만 만들고 안 올린 날)
   * 그 전 묶음에서 찾는다 — 빈 묶음 하나 때문에 사진 있는 차가 사진 없는 차로 보이면 안 된다.
   */
  private async ourPhotos(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    let sets: { vehicleNumber: string; photos: { slot: string; url: string }[] }[];
    try {
      sets = await this.prisma.vehiclePhotoSet.findMany({
        select: { vehicleNumber: true, photos: { select: { slot: true, url: true } } },
        orderBy: { shotOn: 'desc' },
        take: 2000,
      });
    } catch (e) {
      // 사진첩을 안 쓰는 상사 — 사진 칸만 비우고 간다
      this.logger.warn(`차량 사진을 못 읽었습니다: ${(e as Error).message}`);
      return found;
    }

    for (const s of sets) {
      const k = CarviorService.plateKey(s.vehicleNumber);
      if (!k || found.has(k)) continue;
      const pick =
        OUR_PHOTO_ORDER.map((slot) => s.photos.find((p) => p.slot === slot)?.url).find(Boolean) ??
        s.photos[0]?.url;
      if (pick) found.set(k, pick);
    }
    return found;
  }

  /**
   * 줄마다 "어디까지 왔나" 와 "지금 어디 가 있나" 를 붙인다.
   *
   * 둘은 다른 것이다.
   * - **상품화 단계**(PrepSchedule): 검차·성능 → 판금·광택 외주 → 사진 → 매물 등록.
   *   언제 무엇을 끝냈나. 나흘이 목표다.
   * - **지금 자리**(VehicleWorkStage): 오늘 그 차가 판금집에 가 있는지, 공업사에
   *   들어갔는지, 우리 마당으로 돌아왔는지.
   *
   * 한 칸에 담지 않는 까닭: 외주를 "잡은" 차와 실제로 "나가 있는" 차는 다르다.
   * 잡아 놓고 아직 안 보낸 차를 나가 있는 것으로 세면, 찾으러 간 사람이 헛걸음한다.
   *
   * 둘 다 번호로 맞춘다. 못 찾으면 없는 채로 둔다 — 상품화 일정은 10월 이후 차만
   * 들고 있고(PREP_FROM), 작업 기록은 누가 찍은 차에만 있다.
   */
  private async withStages(rows: CarviorShopRow[]): Promise<CarviorShopRow[]> {
    if (!rows.length) return rows;

    const [preps, works] = await Promise.all([
      this.prisma.prepSchedule
        .findMany({
          select: {
            vehicleNumber: true, intakeDate: true,
            inspectedOn: true, outsourcedOn: true, photographedOn: true, listedOn: true,
          },
          orderBy: { intakeDate: 'desc' },
          take: 3000,
        })
        // 상품화 일정을 안 쓰는 상사 — 단계 칸만 비우고 간다
        .catch((e: Error) => {
          this.logger.warn(`상품화 일정을 못 읽었습니다: ${e.message}`);
          return [] as PrepRow[];
        }),
      this.prisma.vehicleWorkStage
        .findMany({
          select: { vehicleNumber: true, place: true, vendorName: true, sentOn: true, memo: true },
          take: 3000,
        })
        .catch((e: Error) => {
          this.logger.warn(`차량 작업 기록을 못 읽었습니다: ${e.message}`);
          return [] as WorkRow[];
        }),
    ]);

    const prepBy = new Map<string, PrepRow>();
    for (const p of preps) {
      const k = CarviorService.plateKey(p.vehicleNumber);
      // 되사온 차는 줄이 둘일 수 있다 — 최근에 들어온 것으로 본다(orderBy 가 그 차례다)
      if (k && !prepBy.has(k)) prepBy.set(k, p);
    }
    const workBy = new Map<string, WorkRow>();
    for (const w of works) {
      const k = CarviorService.plateKey(w.vehicleNumber);
      if (k && !workBy.has(k)) workBy.set(k, w);
    }
    if (!prepBy.size && !workBy.size) return rows;

    return rows.map((r) => {
      const k = CarviorService.plateKey(r.carNumber);
      if (!k) return r;
      const p = prepBy.get(k);
      const w = workBy.get(k);
      if (!p && !w) return r;
      return {
        ...r,
        ...(p ? { prep: CarviorService.prepOf(p) } : {}),
        ...(w ? { work: CarviorService.workOf(w) } : {}),
      };
    });
  }

  /** 상품화가 어디까지 왔나 — 끝낸 단계 수와 다음 할 일. */
  private static prepOf(p: PrepRow): CarviorShopPrep {
    const done = PREP_STEPS.filter((s) => p[s.key] != null).length;
    const next = PREP_STEPS.find((s) => p[s.key] == null);
    /*
      들어온 날부터 며칠.

      다 끝난 차는 **매물 등록까지 걸린 날수**로 센다. 끝난 차를 오늘까지 세면
      날수가 매일 늘어서, 지난달에 제때 끝낸 차도 한참 늦은 것처럼 보인다.
    */
    const end = p.listedOn ?? new Date();
    const days = Math.max(0, Math.round((+end - +p.intakeDate) / 86_400_000));
    return {
      done,
      total: PREP_STEPS.length,
      next: next?.label ?? null,
      days,
      // 다 끝난 차도 나흘을 넘겼으면 넘긴 것이다 — 기록으로 남는다
      late: days > PREP_TARGET_DAYS,
    };
  }

  /** 지금 어디 가 있나. */
  private static workOf(w: WorkRow): CarviorShopWork {
    const sentOn = w.sentOn ? w.sentOn.toISOString().slice(0, 10) : null;
    return {
      place: w.place,
      placeLabel: WORK_PLACE_KO[w.place] ?? w.place,
      // 우리 마당에 있는 차는 "나가 있는 날수" 가 없다
      away: w.place !== 'SHOP',
      vendorName: w.vendorName,
      sentOn,
      awayDays:
        w.place !== 'SHOP' && w.sentOn
          ? Math.max(0, Math.round((Date.now() - +w.sentOn) / 86_400_000))
          : null,
      memo: w.memo,
    };
  }

  /** 차량번호에서 공백·하이픈을 털어 낸 맞춤 열쇠. 짧으면 안 쓴다(빈 값끼리 묶이는 것을 막는다). */
  private static plateKey(raw: string | null | undefined): string | null {
    const k = (raw ?? '').replace(/[\s-]/g, '');
    return k.length >= 5 ? k : null;
  }

  private async myBizNumber(): Promise<string> {
    const tenantId = currentTenantId();
    if (tenantId == null) return '';
    const t = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { carviorBizNumber: true },
    });
    return (t?.carviorBizNumber ?? '').replace(/[^0-9]/g, '');
  }

  /** 우리 상사로 온 소속 신청. 번호가 아직 없으면 빈 목록 — 막는 것이 아니라 없는 것이다. */
  async shopApplicants(): Promise<CarviorShopApplicant[]> {
    if (!this.lookupKey) return [];
    const biz = await this.myBizNumber();
    if (biz.length < 10) return [];

    try {
      const res = await fetch(
        `${this.baseUrl}/api/v1/internal/biz/shop-applicants?bizNumber=${encodeURIComponent(biz)}`,
        { headers: { 'x-internal-key': this.lookupKey }, signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) {
        this.logger.warn(`carvior 소속 신청 조회가 거절됐습니다(${res.status}).`);
        return [];
      }
      const body = (await res.json()) as { rows?: CarviorShopApplicant[] };
      return body.rows ?? [];
    } catch (e) {
      this.logger.warn(`carvior 에 소속 신청을 묻지 못했습니다: ${(e as Error).message}`);
      return [];
    }
  }

  /**
   * 소속 승인·거절.
   *
   * 승인하면 그분이 carvior.store 에 올린 매물과 신청한 검차가 상사매물에 들어온다.
   * 거절해도 그분 계정은 그대로다 — 우리 상사 사람이 아니라고 표시할 뿐이다.
   */
  async reviewShopApplicant(id: number, action: 'approve' | 'reject'): Promise<unknown> {
    if (!this.lookupKey) {
      throw new ServiceUnavailableException('카비어 연동이 아직 열려 있지 않습니다.');
    }
    const biz = await this.myBizNumber();
    if (biz.length < 10) {
      throw new BadRequestException(
        '이 상사에 사업자등록번호가 없습니다. 상사매물 화면에서 먼저 등록해 주세요.',
      );
    }

    const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/shop-applicants/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-internal-key': this.lookupKey },
      body: JSON.stringify({ bizNumber: biz, action }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    if (!res.ok) {
      throw new BadRequestException(body?.message ?? '처리하지 못했습니다.');
    }
    return body;
  }

  /**
   * 카비어 상사매물 쪽에 무언가를 **바꾸라고** 보내는 한 길.
   *
   * 사업자등록번호는 여기서 붙인다. 화면이 보낸 값을 그대로 실어 보내면 아무 번호나
   * 적어 넣고 남의 상사 매물을 바꿀 수 있다 — 그 번호는 이 서버가 자기 테넌트에서
   * 읽은 값이어야 한다.
   */
  private async writeToShop(
    path: string,
    method: 'PATCH' | 'POST',
    payload: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.lookupKey) {
      throw new ServiceUnavailableException('카비어 연동이 아직 열려 있지 않습니다.');
    }
    const biz = await this.myBizNumber();
    if (biz.length < 10) {
      throw new BadRequestException(
        '이 상사에 사업자등록번호가 없습니다. 상사매물 화면에서 먼저 등록해 주세요.',
      );
    }

    const res = await fetch(`${this.baseUrl}/api/v1/internal/biz/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-internal-key': this.lookupKey },
      body: JSON.stringify({ ...payload, bizNumber: biz }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    if (!res.ok) throw new BadRequestException(body?.message ?? '처리하지 못했습니다.');
    return body;
  }

  /**
   * 판매완료 표시 — 되돌릴 수 있다.
   *
   * 차를 팔고 나서 카비어 담당자에게 연락할 일을 없애는 자리다. 되돌리기를 같이 두는
   * 까닭은, 잘못 누른 줄을 상사에서 바로 되돌릴 수 없으면 또 연락해야 하기 때문이다.
   */
  async markSold(itemId: number, sold: boolean): Promise<unknown> {
    return this.writeToShop(`shop-items/${itemId}/sold`, 'PATCH', { sold });
  }

  /**
   * 검차 끝난 차를 매물로 올린다.
   *
   * 올린 매물은 바로 게시되지 않고 카비어 검토를 거친다 — 상사매물에서는 "검토중"
   * 으로 보인다. 누르는 순간 전체매물에 올라가면 되돌릴 방법이 없다.
   */
  async listFromBooking(input: {
    bookingId: number;
    priceManWon: number;
    contact: string;
    year?: number;
    mileage?: number;
  }): Promise<unknown> {
    return this.writeToShop('shop-items/from-booking', 'POST', { ...input });
  }

  async findInspections(limit = 100): Promise<CarviorInspection[]> {
    const c = await this.creds();
    const res = await this.get(
      `/api/v1/partner-api/${c.partner}/inspections?limit=${encodeURIComponent(String(limit))}`,
      c,
    );
    const body = (await res.json()) as { data?: CarviorInspection[] };
    return body.data ?? [];
  }

  /**
   * 이 건에 보낼 수 있는 평가사들 — 가까운 순.
   *
   * 연락처는 저쪽이 아예 안 보낸다. 배정 전 평가사들의 번호가 깔리면 상사가 직접
   * 연락해 일정을 잡고 카비어는 그걸 모르게 된다.
   */
  async inspectionDrivers(id: number): Promise<CarviorDriver[]> {
    const c = await this.creds();
    const res = await this.get(`/api/v1/partner-api/${c.partner}/inspections/${id}/drivers`, c);
    const body = (await res.json()) as { data?: CarviorDriver[] };
    return body.data ?? [];
  }

  /** 평가사 배정. 끝났거나 취소된 건은 저쪽이 막는다. */
  async assignInspection(id: number, driverId: string, driverName: string): Promise<unknown> {
    const c = await this.creds();
    const res = await this.send(
      'PATCH',
      `/api/v1/partner-api/${c.partner}/inspections/${id}/assign`,
      { driverId, driverName },
      c,
    );
    return res.json();
  }

  /**
   * 배정 초기화 — 붙어 있는 평가사를 뗀다.
   *
   * 바꾸기만 있으면, 담당 지역에 고를 사람이 없거나 다 쉬는 중일 때 잘못 붙은
   * 평가사를 떼지도 못한 채 그 사람이 오기를 기다리게 된다.
   */
  async unassignInspection(id: number): Promise<unknown> {
    const c = await this.creds();
    const res = await this.send(
      'DELETE',
      `/api/v1/partner-api/${c.partner}/inspections/${id}/assign`,
      undefined,
      c,
    );
    return res.json();
  }

  /**
   * 명의이전 자동차등록증 — 사진을 올리고 딜러·차주에게 보낸다.
   *
   * 사진은 선택이다. 이미 올려 둔 것이 있으면 사진 없이 나머지 대상에게만 보낼 수 있고,
   * 둘 다 안 고르고 사진만 올리면 문자 없이 사진만 바뀐다(잘못 올린 것 정정용).
   * 대상별 1회 제한과 과금 기록은 저쪽에 있다 — 여기서 다시 세지 않는다.
   */
  async sendRegistration(
    id: number,
    fields: {
      message?: string;
      sendToDealer?: boolean;
      sendToCustomer?: boolean;
      dealerPhone?: string;
      customerPhone?: string;
    },
    file?: { buffer: Buffer; mimetype: string; originalname: string },
  ): Promise<unknown> {
    const c = await this.creds();
    const form = new FormData();
    if (file) {
      form.append('photo', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname);
    }
    if (fields.message) form.append('message', fields.message);
    form.append('sendToDealer', fields.sendToDealer ? 'true' : 'false');
    form.append('sendToCustomer', fields.sendToCustomer ? 'true' : 'false');
    if (fields.dealerPhone) form.append('dealerPhone', fields.dealerPhone);
    if (fields.customerPhone) form.append('customerPhone', fields.customerPhone);

    const res = await this.send(
      'POST',
      `/api/v1/partner-api/${c.partner}/inspections/${id}/registration`,
      form,
      c,
    );
    return res.json();
  }

  /**
   * 이 상사 건에 달린 고객 후기.
   *
   * 후기는 카비어가 이미 받고 있다 — 고객이 리포트 화면에서 별점을 남긴다. 우리는
   * 읽기만 한다. 상사가 자기 건의 후기를 쓸 수 있으면 평점이 평점이 아니게 된다.
   */
  async findReviews(): Promise<CarviorReview[]> {
    const c = await this.creds();
    const res = await this.get(`/api/v1/partner-api/${c.partner}/reviews`, c);
    const body = (await res.json()) as { data?: CarviorReview[] };
    return body.data ?? [];
  }

  /**
   * 이미 진단이 돌고 있는 차인지.
   *
   * 주문 버튼을 누르기 전에 확인한다 — 같은 차를 두 번 맡기면 평가사가 두 명 가고
   * 진단비도 두 번 나간다. 저쪽에서도 막지만, 막힌 걸 400으로 알게 되면 적어 넣은
   * 내용이 날아간다.
   */
  async isAlreadyRequested(carNumber: string): Promise<boolean> {
    const body = await this.publicGetOne<{ isDuplicate?: boolean }>(`${REQUEST_PATH}/check-duplicate`, {
      carNumber,
    });
    return !!body?.isDuplicate;
  }

  /**
   * 그 날 그 주소로 갈 수 있는 평가사가 있는 시간대.
   *
   * 아무 시간이나 적어 보내면 접수는 되지만 배정이 안 돼서 하루를 버린다 —
   * 실제로 활동 중인 평가사가 있는 시간만 고르게 한다.
   */
  async availableSlots(address: string, date: string): Promise<unknown> {
    return this.publicGetOne(`${REQUEST_PATH}/available-slots`, { address, date });
  }


  /**
   * 열쇠 없이 부르는 공개 API.
   *
   * 시세를 못 불러와도 매입 등록 자체는 되어야 하므로, 실패하면 빈 목록을 준다 —
   * 화면에서는 "비교할 매물을 찾지 못했어요"로 보인다.
   */
  private async publicGet<T>(path: string, params: Record<string, string>): Promise<T[]> {
    const query = new URLSearchParams(params).toString();
    try {
      const res = await fetch(`${this.baseUrl}${path}?${query}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`카비어 시세 조회 실패 ${res.status}: ${path}`);
        return [];
      }
      const body: unknown = await res.json();
      return Array.isArray(body) ? (body as T[]) : [];
    } catch (e) {
      this.logger.warn(`카비어 시세 조회 실패: ${(e as Error).message}`);
      return [];
    }
  }

  /**
   * 열쇠 없이 부르는 공개 API — 목록이 아니라 객체 하나를 주는 것들.
   *
   * publicGet()은 배열이 아니면 빈 배열로 떨어뜨리기 때문에 중복 확인·예약 가능 시간
   * 같은 응답을 받을 수 없다. 여기서는 실패하면 null을 준다 — 확인을 못 했다는 것과
   * "중복 아님"은 다르다. 호출하는 쪽이 그 둘을 갈라 쓰게 한다.
   */
  private async publicGetOne<T>(path: string, params: Record<string, string>): Promise<T | null> {
    const query = new URLSearchParams(params).toString();
    try {
      const res = await fetch(`${this.baseUrl}${path}?${query}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`카비어 조회 실패 ${res.status}: ${path}`);
        return null;
      }
      return (await res.json()) as T;
    } catch (e) {
      this.logger.warn(`카비어 조회 실패: ${(e as Error).message}`);
      return null;
    }
  }

  private async get(path: string, creds: { partner: string; clientId: string; clientSecret: string }): Promise<Response> {
    return this.send('GET', path, undefined, creds);
  }

  /**
   * 토큰을 달아 치고, 만료되면 한 번 다시 친다.
   *
   * ⚠ 실패했을 때 저쪽이 보낸 메시지를 그대로 올려보낸다. 전에는 전부
   * "계약 목록을 가져오지 못했습니다"로 덮었는데, 검차 주문은 "이미 진단이 진행
   * 중입니다"·"희망 일시가 필요합니다"처럼 **사람이 읽고 고칠 수 있는 이유**가
   * 오기 때문에 덮으면 화면에서 뭘 고쳐야 할지 알 수 없다.
   */
  private async send(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    creds: { partner: string; clientId: string; clientSecret: string },
  ): Promise<Response> {
    /*
      사진이 붙는 요청(등록증)은 FormData 로 온다. 그때는 JSON 으로 싸지 않고 그대로
      넘기며, Content-Type 도 **직접 적지 않는다** — 경계 문자열(boundary)은 fetch 가
      만들어 붙이는 것이라, 손으로 적으면 저쪽이 본문을 못 가른다.
    */
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    const call = async () =>
      fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.accessToken(creds)}`,
          ...(body === undefined || isForm ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: isForm ? (body as FormData) : JSON.stringify(body) }),
        // 사진이 붙으면 올리는 데 더 걸린다
        signal: AbortSignal.timeout(isForm ? 60_000 : 20_000),
      });

    let res = await call();
    // 만료 시각을 넉넉히 잡아도 서버 시계가 어긋나면 401이 올 수 있다. 한 번은 새 토큰으로 다시 친다.
    if (res.status === 401) {
      this.tokens.delete(creds.clientId);
      res = await call();
    }

    if (!res.ok) {
      const reason = await this.readMessage(res);
      this.logger.warn(`카비어 ${method} 실패 ${res.status}: ${path} — ${reason ?? '이유 없음'}`);
      // 409는 중복, 400은 보낸 내용이 모자란 것. 둘 다 사람이 고칠 수 있으니 그대로 전한다.
      if (res.status === 409) throw new ConflictException(reason ?? '이미 접수된 차량입니다.');
      if (res.status === 400) throw new BadRequestException(reason ?? '보낸 내용이 올바르지 않습니다.');
      throw new ServiceUnavailableException(reason ?? '카비어와 통신하지 못했습니다.');
    }

    return res;
  }

  /** Nest가 보내는 에러 본문({ message }) 에서 사람이 읽을 문장만 꺼낸다. */
  private async readMessage(res: Response): Promise<string | null> {
    try {
      const body = (await res.json()) as { message?: string | string[]; error_description?: string };
      const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
      return msg || body.error_description || null;
    } catch {
      return null;
    }
  }

  private async accessToken(creds: { partner: string; clientId: string; clientSecret: string }): Promise<string> {
    // 열쇠마다 따로 캐시한다 — 상사가 갈리면 토큰도 갈려야 한다.
    const cached = this.tokens.get(creds.clientId);
    if (cached && Date.now() < cached.expiresAt) return cached.value;

    const res = await fetch(`${this.baseUrl}${TOKEN_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      }),
    });

    if (!res.ok) {
      this.logger.error(`카비어 토큰 발급 실패 ${res.status}`);
      throw new ServiceUnavailableException('카비어 인증에 실패했습니다. 발급받은 열쇠를 확인해 주세요.');
    }

    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) {
      throw new ServiceUnavailableException('카비어 인증 응답에 토큰이 없습니다.');
    }

    // 만료 1분 전에 새로 받는다 — 딱 맞춰 쓰면 요청이 오가는 사이에 만료될 수 있다.
    this.tokens.set(creds.clientId, {
      value: body.access_token,
      expiresAt: Date.now() + Math.max((body.expires_in ?? 3600) - 60, 60) * 1000,
    });
    return body.access_token;
  }
}

/*
  조합임원 검차 선착순 — 남은 자리.

  carvior 쪽 공개 API 라 열쇠가 필요 없다. 못 받으면 null 을 준다 — 화면은 숫자 없이
  안내만 보여주고 넘어간다. 여기서 실패를 던지면 비즈 홈이 같이 죽는다.
*/
async function fetchUnionFree(baseUrl: string): Promise<{ used: number; limit: number; remaining: number } | null> {
  try {
    const res = await fetch(`${baseUrl}/api/v1/external/request/union-free-count`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { used?: number; limit?: number; remaining?: number };
    return {
      used: Number(d?.used) || 0,
      limit: Number(d?.limit) || 0,
      remaining: Number(d?.remaining) || 0,
    };
  } catch {
    return null;
  }
}

@Controller('carvior')
export class CarviorController {
  private readonly logger = new Logger('carvior-controller');

  constructor(private readonly carvior: CarviorService,
    /** 성능점검기록부는 상사 자료라 상사 DB 에 둔다 */
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

/**
   * 조합임원 검차 선착순 남은 자리 — 홈 안내 팝업이 읽는다.
   *
   * 브라우저가 carvior 를 직접 부르면 도메인이 달라 CORS 가 걸린다. 여기로 돌린다.
   */
  @Public()
  @Get('union-free')
  unionFree() {
    return fetchUnionFree(this.carvior.baseUrlForPromo);
  }

    /** 연동이 켜져 있는지 — 프론트가 탭을 보여줄지 판단한다. */
  @Get('status')
  async status() {
    return { enabled: this.carvior.enabled, ...(await this.carvior.whoami()) };
  }

  @Get('contracts')
  contracts() {
    return this.carvior.findContracts();
  }

  /** 시세 조회 — 차명으로 등급 찾기 */
  @Get('car-spec/search')
  searchSpecs(@Query('q') q?: string) {
    const term = (q ?? '').trim();
    // 빈 검색어로 저쪽을 두드리지 않는다 — 글자를 지웠을 때도 요청이 나간다.
    return term ? this.carvior.searchSpecs(term) : { query: '', specs: [] };
  }

  /** 시세 조회 — 고른 등급의 매물 */
  @Get('car-spec/listings')
  listings(
    @Query('manufacturer') manufacturer?: string,
    @Query('model') model?: string,
    @Query('badge') badge?: string,
  ) {
    if (!manufacturer || !model || !badge) return [];
    return this.carvior.findListings(manufacturer, model, badge);
  }

  /* ───────────────── 검차 맡기기 ───────────────── */

  /**
   * 검차를 맡긴다 — **관리자만**.
   *
   * 누르면 진단비가 상사 청구액에 올라간다. 직원이 차 보러 가기 전에 자유롭게
   * 누르게 하면 월말에 청구액을 보고 놀라게 된다. 직원이 필요하다고 하면 관리자가
   * 눌러주는 흐름으로 시작하고, 쓰다 보고 풀지 결정한다(푸는 건 쉽고 조이는 건 어렵다).
   */
  /**
   * 발주사 패널 입장표.
   *
   * 관리자만이다 — 패널에서는 배정을 바꾸고 차주 연락처까지 보인다. 직원에게
   * 열어 줄 이유가 생기면 그때 풀면 된다(푸는 건 쉽고 조이는 건 어렵다).
   */
  @Roles(Role.ADMIN)
  @Get('panel-ticket')
  panelTicket() {
    return this.carvior.panelTicket();
  }

  @Roles(Role.ADMIN)
  @Post('inspection-request')
  async requestInspection(@Body() body: InspectionOrder, @CurrentUser() user: AuthUser) {
    const carNumber = body?.carNumber?.trim();
    if (!carNumber) throw new BadRequestException('차량번호를 적어 주세요.');

    // 적어 넣은 내용이 날아가지 않게 보내기 전에 먼저 본다. 확인 자체가 실패하면
    // (null) 막지 않고 보낸다 — 저쪽에서 한 번 더 걸러낸다.
    if (await this.carvior.isAlreadyRequested(carNumber)) {
      throw new ConflictException(`${carNumber}는 이미 카비어에 진단이 접수된 차량입니다.`);
    }

    const result = await this.carvior.requestInspection({
      ...body,
      carNumber,
      // 리포트 완료 알림톡을 누가 받을지. 적어 보내지 않았으면 누른 사람이 받는다.
      dealerName: body.dealerName?.trim() || user.name,
    });

    /*
      누가 맡겼는지 우리 쪽에 적어 둔다.

      카비어는 신청자를 글자 한 줄로만 들고 있어서, 동명이인이나 오타가 나면 나중에
      "이 차 누가 맡겼냐"에 아무도 답을 못 한다.

      ⚠ 적다가 실패해도 접수는 **이미 끝났다.** 여기서 던지면 화면에는 실패로 보이고
        사람은 한 번 더 누른다 — 그러면 같은 차가 두 번 접수되고 진단비도 두 번 나간다.
    */
    const bookingId = Number((result as { id?: number | string })?.id);
    if (Number.isFinite(bookingId)) {
      try {
        await this.prisma.inspectionOrder.upsert({
          where: { bookingId },
          create: { bookingId, carNumber, orderedById: user.id },
          update: { orderedById: user.id },
        });
      } catch (e) {
        this.logger.warn(`맡긴 사람을 적어 두지 못했습니다(접수는 됐습니다): ${(e as Error).message}`);
      }
    }
    return result;
  }

  /** 맡긴 검차들의 진행 상태 — 전 직원이 본다. 리포트는 다 같이 봐야 쓸모가 있다. */
  @Get('inspections')
  inspections(@Query('limit') limit?: string) {
    return this.carvior.findInspections(Math.min(Math.max(Number(limit) || 100, 1), 500));
  }

  /**
   * 상사매물 — 우리 상사 사람이 carvior.store 에 올린 매물과 신청한 검차.
   * 전 직원이 본다. 상사 번호는 서버가 테넌트에서 읽으므로 받을 것이 없다.
   */
  @Get('shop-items')
  shopItems(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('since') since?: string,
    @Query('until') until?: string,
  ) {
    return this.carvior.shopItems(user, Math.min(Math.max(Number(limit) || 300, 1), 1000), since, until);
  }

  /**
   * 사업자등록번호 등록 — 카비어 운영자만. 서비스가 다시 본다.
   *
   * 화면에서 바로 적게 둔 까닭: 이 값이 없으면 상사매물이 통째로 안 뜨는데, 전에는
   * 컨트롤 DB 에 UPDATE 를 치는 것이 유일한 길이었다. 상사를 열 때마다 사람이
   * SQL 을 쳐야 하는 자리는 언젠가 반드시 빠뜨린다.
   */
  @Roles(Role.ADMIN)
  @Patch('shop-biz-number')
  setShopBizNumber(@Body() body: { bizNumber?: string }) {
    return this.carvior.setShopBizNumber(body?.bizNumber ?? '');
  }

  /**
   * 판매완료 표시·되돌리기 — 차량 수정 권한이 있는 사람만.
   *
   * 전 직원에게 열지 않은 까닭: 카비어에 게시된 실제 매물이 바뀐다. 잘못 눌러도
   * 되돌릴 수는 있지만, 그 사이 전체매물에서 그 차가 내려간다.
   *
   * 역할(Role.ADMIN)이 아니라 권한으로 보는 까닭: 대표님이 차 담당 직원에게 넘기실
   * 수 있어야 하는데, 역할로 가리면 그 직원에게 ADMIN 을 달아야 하고 그러면 급여·
   * 정산 장부까지 통째로 열린다.
   */
  @Patch('shop-items/:id/sold')
  markSold(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: { sold?: boolean }) {
    assertVehicleEditor(user);
    const itemId = Number(id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      throw new BadRequestException('매물을 찾을 수 없습니다.');
    }
    return this.carvior.markSold(itemId, body?.sold !== false);
  }

  /** 검차 끝난 차를 스마트옥션에 올린다 — 차량 수정 권한이 있는 사람만. */
  @Post('shop-items/from-booking')
  listFromBooking(
    @CurrentUser() user: AuthUser,
    @Body() body: { bookingId?: number; priceManWon?: number; contact?: string; year?: number; mileage?: number },
  ) {
    assertVehicleEditor(user);
    const bookingId = Number(body?.bookingId);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      throw new BadRequestException('검차 건을 찾을 수 없습니다.');
    }
    const priceManWon = Number(body?.priceManWon);
    if (!Number.isFinite(priceManWon) || priceManWon <= 0) {
      throw new BadRequestException('판매가를 적어 주세요.');
    }
    const contact = (body?.contact ?? '').trim();
    if (contact.replace(/\D/g, '').length < 10) {
      throw new BadRequestException('연락처를 적어 주세요.');
    }
    return this.carvior.listFromBooking({
      bookingId,
      priceManWon,
      contact,
      year: Number(body?.year) > 1900 ? Number(body.year) : undefined,
      mileage: Number(body?.mileage) > 0 ? Number(body.mileage) : undefined,
    });
  }

  /** 우리 상사로 온 소속 신청 — 전 직원이 본다(누가 들어오려 하는지는 숨길 일이 아니다). */
  @Get('shop-applicants')
  shopApplicants() {
    return this.carvior.shopApplicants();
  }

  /** 소속 승인·거절 — 관리자(대표님·사무장님)만. */
  @Roles(Role.ADMIN)
  @Patch('shop-applicants/:id')
  reviewShopApplicant(@Param('id') id: string, @Body() body: { action?: 'approve' | 'reject' }) {
    const action = body?.action;
    if (action !== 'approve' && action !== 'reject') {
      throw new BadRequestException('승인 또는 거절만 할 수 있습니다.');
    }
    return this.carvior.reviewShopApplicant(Number(id), action);
  }

  /** 그 주소·날짜에 갈 수 있는 평가사가 있는 시간대 */
  @Get('available-slots')
  availableSlots(@Query('address') address?: string, @Query('date') date?: string) {
    if (!address?.trim() || !date?.trim()) {
      throw new BadRequestException('주소와 날짜를 모두 적어 주세요.');
    }
    return this.carvior.availableSlots(address.trim(), date.trim());
  }

  /** 이미 진단이 돌고 있는 차인지 — 주문 폼에서 차량번호를 적는 동안 확인한다 */
  @Get('check-duplicate')
  async checkDuplicate(@Query('carNumber') carNumber?: string) {
    const target = carNumber?.trim();
    if (!target) return { isDuplicate: false };
    return { isDuplicate: await this.carvior.isAlreadyRequested(target) };
  }

  /** 이 건에 보낼 수 있는 평가사들 — 고르는 건 관리자지만, 누가 올지는 다 같이 본다. */
  @Get('inspections/:id/drivers')
  drivers(@Param('id') id: string) {
    return this.carvior.inspectionDrivers(Number(id));
  }

  /** 평가사 배정 — 관리자만. 누르면 그 사람 일정에 들어간다. */
  @Roles(Role.ADMIN)
  @Patch('inspections/:id/assign')
  assign(@Param('id') id: string, @Body() body: { driverId?: string; driverName?: string }) {
    const driverId = (body?.driverId ?? '').trim();
    const driverName = (body?.driverName ?? '').trim();
    if (!driverId || !driverName) throw new BadRequestException('평가사를 골라 주세요.');
    return this.carvior.assignInspection(Number(id), driverId, driverName);
  }

  /**
   * 배정 초기화 — 관리자만. 다시 배정 대기로 돌아간다.
   *
   * 자동배정을 다시 태우지는 않는다(저쪽도 안 태운다) — 방금 뗀 사람이 제일 가까우면
   * 그대로 다시 붙어서 아무 일도 안 일어난 것으로 보인다.
   */
  @Roles(Role.ADMIN)
  @Delete('inspections/:id/assign')
  unassign(@Param('id') id: string) {
    return this.carvior.unassignInspection(Number(id));
  }

  /** 명의이전 등록증 올리기·보내기 — 관리자만(문자는 건당 돈이 나간다). */
  @Roles(Role.ADMIN)
  @Post('inspections/:id/registration')
  @UseInterceptors(
    FileInterceptor('photo', { storage: memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } }),
  )
  registration(
    @Param('id') id: string,
    @Body() body: { message?: string; sendToDealer?: string; sendToCustomer?: string; dealerPhone?: string; customerPhone?: string },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.carvior.sendRegistration(
      Number(id),
      {
        message: body?.message,
        sendToDealer: body?.sendToDealer === 'true',
        sendToCustomer: body?.sendToCustomer === 'true',
        dealerPhone: body?.dealerPhone,
        customerPhone: body?.customerPhone,
      },
      file ? { buffer: file.buffer, mimetype: file.mimetype, originalname: file.originalname } : undefined,
    );
  }

  /* ── 법정 성능점검기록부 ───────────────────────────────────────────────────
     성능점검업체가 발급해 주는 서류다. 카비어가 만들지도 쓰지도 않으므로 우리 DB 에
     둔다 — 연동이 끊겨도 상사가 자기 서류를 찾을 수 있어야 한다.
     ──────────────────────────────────────────────────────────────────────── */

  /**
   * 이 건에 대해 **우리 쪽이 들고 있는 것** — 서류와, 맡긴 직원.
   *
   * 한 번에 준다. 서랍을 열 때마다 두 번 물으면 느린 것이 눈에 보인다.
   */
  @Get('inspections/:id/local')
  async local(@Param('id') id: string) {
    const bookingId = Number(id);
    const [documents, order, claim] = await Promise.all([
      this.prisma.inspectionDocument.findMany({
        where: { bookingId },
        orderBy: { createdAt: 'desc' },
        include: { uploadedBy: { select: { name: true } } },
      }),
      this.prisma.inspectionOrder.findUnique({
        where: { bookingId },
        include: { orderedBy: { select: { id: true, name: true, position: true, department: true } } },
      }),
      /* 이 건에 적어 둔 문제 제기. 서랍에서 바로 고쳐 적거나 지울 수 있어야 한다. */
      this.prisma.inspectionClaim.findUnique({
        where: { bookingId },
        include: { createdBy: { select: { name: true, position: true } } },
      }),
    ]);
    return { documents, orderedBy: order?.orderedBy ?? null, claim: claim ?? null };
  }

  /** 성능점검기록부 올리기 — 관리자만. 같은 건에 다시 올리면 바뀐다. */
  @Roles(Role.ADMIN)
  @Post('inspections/:id/documents')
  @UseInterceptors(
    FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1 } }),
  )
  async addDocument(
    @Param('id') id: string,
    @Body() body: { carNumber?: string; kind?: string },
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('올릴 파일이 없습니다.');
    const bookingId = Number(id);
    if (!Number.isFinite(bookingId)) throw new BadRequestException('접수 번호가 올바르지 않습니다.');
    const kind = (body?.kind ?? 'PERFORMANCE').trim() || 'PERFORMANCE';

    const before = await this.prisma.inspectionDocument.findUnique({
      where: { bookingId_kind: { bookingId, kind } },
    });
    const url = await this.storage.save(file, 'inspection/documents');
    const row = await this.prisma.inspectionDocument.upsert({
      where: { bookingId_kind: { bookingId, kind } },
      create: {
        bookingId,
        kind,
        carNumber: (body?.carNumber ?? '').trim().slice(0, 20),
        url,
        originalName: file.originalname.slice(0, 200),
        uploadedById: user.id,
      },
      update: { url, originalName: file.originalname.slice(0, 200), uploadedById: user.id },
    });
    // 옛 파일은 DB 가 새 주소를 받은 뒤에 치운다 — 먼저 지웠다가 실패하면 깨진 주소가 남는다
    if (before?.url && before.url !== url) await this.storage.remove(before.url).catch(() => undefined);
    return row;
  }

  /** 잘못 올린 것 지우기 — 관리자만. */
  @Roles(Role.ADMIN)
  @Delete('inspections/:id/documents/:kind')
  async removeDocument(@Param('id') id: string, @Param('kind') kind: string) {
    const bookingId = Number(id);
    const row = await this.prisma.inspectionDocument.findUnique({
      where: { bookingId_kind: { bookingId, kind } },
    });
    if (!row) return { ok: true };
    await this.prisma.inspectionDocument.delete({ where: { id: row.id } });
    await this.storage.remove(row.url).catch(() => undefined);
    return { ok: true };
  }

  /* ── 평가사 기록 ───────────────────────────────────────────────────────────
     고객 후기는 카비어 것을 읽어 오고, 과진단·오진단 같은 문제 제기는 우리가 적는다.
     둘을 평가사별로 묶어서 "이 사람에게 몇 건 맡겼고, 몇 건이 끝났고, 몇 번 문제가
     있었나" 를 숫자로 본다.
     ──────────────────────────────────────────────────────────────────────── */

  /** 우리 건에 달린 고객 후기 — 전 직원이 본다. */
  @Get('reviews')
  reviews() {
    return this.carvior.findReviews();
  }

  /** 우리가 적어 둔 문제 제기 — 전 직원이 본다. 숨기면 같은 일이 반복된다. */
  @Get('claims')
  claims() {
    return this.prisma.inspectionClaim.findMany({
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { name: true, position: true } } },
    });
  }

  /**
   * 문제 제기 적기 — 관리자만. 한 건에 한 장만 둔다(다시 적으면 덮어쓴다).
   *
   * ⚠ 이건 **우리 기록**이지 카비어에 올리는 이의제기가 아니다. 바로 올라가면 적는
   *   사람이 조심하게 되어 솔직한 기록이 안 남는다. 모아서 상사가 판단한 뒤 말한다.
   */
  @Roles(Role.ADMIN)
  @Post('inspections/:id/claim')
  async addClaim(
    @Param('id') id: string,
    @Body() body: { kind?: string; note?: string; carNumber?: string; driverId?: string; driverName?: string },
    @CurrentUser() user: AuthUser,
  ) {
    const bookingId = Number(id);
    if (!Number.isFinite(bookingId)) throw new BadRequestException('접수 번호가 올바르지 않습니다.');
    const kind = (body?.kind ?? '').trim();
    const note = (body?.note ?? '').trim();
    if (!kind) throw new BadRequestException('어떤 문제인지 골라 주세요.');
    if (!note) throw new BadRequestException('무슨 일이 있었는지 한 줄만 적어 주세요.');

    const data = {
      carNumber: (body?.carNumber ?? '').trim().slice(0, 20),
      driverId: (body?.driverId ?? '').trim().slice(0, 40) || null,
      driverName: (body?.driverName ?? '').trim().slice(0, 40) || null,
      kind: kind.slice(0, 20),
      note: note.slice(0, 2000),
      createdById: user.id,
    };
    return this.prisma.inspectionClaim.upsert({
      where: { bookingId },
      create: { bookingId, ...data },
      update: data,
    });
  }

  /** 잘못 적은 것 지우기 — 관리자만. */
  @Roles(Role.ADMIN)
  @Delete('inspections/:id/claim')
  async removeClaim(@Param('id') id: string) {
    await this.prisma.inspectionClaim.deleteMany({ where: { bookingId: Number(id) } });
    return { ok: true };
  }

  /** 우리 건에서 빼 둔 평가사 — 전 직원이 본다(왜 그 사람이 안 보이는지 알아야 한다). */
  @Get('excluded-drivers')
  excluded() {
    return this.prisma.excludedDriver.findMany({
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { name: true } } },
    });
  }

  /**
   * 평가사 빼 두기 — 관리자만.
   *
   * ⚠ 자르는 게 아니라 **우리 화면에서 고를 수 없게** 하는 것이다. 평가사를 자르는 건
   *   카비어가 할 일이지 상사 한 곳이 할 일이 아니다. 그리고 지금은 상사가 직접
   *   배정할 때만 걸린다 — 카비어 자동배정은 이 목록을 모른다.
   */
  @Roles(Role.ADMIN)
  @Post('excluded-drivers')
  async exclude(
    @Body() body: { driverId?: string; driverName?: string; reason?: string },
    @CurrentUser() user: AuthUser,
  ) {
    const driverId = (body?.driverId ?? '').trim();
    const driverName = (body?.driverName ?? '').trim();
    const reason = (body?.reason ?? '').trim();
    if (!driverId || !driverName) throw new BadRequestException('평가사를 골라 주세요.');
    if (!reason) throw new BadRequestException('왜 빼시는지 한 줄만 적어 주세요 — 나중에 푸실 때 근거가 됩니다.');
    const data = { driverName: driverName.slice(0, 40), reason: reason.slice(0, 1000), createdById: user.id };
    return this.prisma.excludedDriver.upsert({
      where: { driverId },
      create: { driverId: driverId.slice(0, 40), ...data },
      update: data,
    });
  }

  /** 다시 받기 — 관리자만. */
  @Roles(Role.ADMIN)
  @Delete('excluded-drivers/:driverId')
  async unexclude(@Param('driverId') driverId: string) {
    await this.prisma.excludedDriver.deleteMany({ where: { driverId } });
    return { ok: true };
  }

  /* ── 전 상사 보기 ────────────────────────────────────────────────────────────
     카비어 운영자만 지나간다. 서비스가 다시 본다(acrossTenants) — 데코레이터만
     믿으면 새 길을 낼 때 붙이는 걸 잊는다.

     ⚠ @Roles(Role.ADMIN) 은 **모자란다.** 상사마다 대표님이 ADMIN 이라서,
       역할만 보면 2번 상사 대표님이 남의 상사 검차를 본다.
     ──────────────────────────────────────────────────────────────────────── */

  /** 내가 전 상사를 볼 수 있는 사람인가 — 화면이 칸을 띄울지 가른다. */
  @Get('scope')
  scope() {
    return { all: isPlatformOperator() };
  }

  @Roles(Role.ADMIN)
  @Get('all/inspections')
  allInspections(@Query('limit') limit?: string) {
    return this.carvior.findAllInspections(Math.min(Math.max(Number(limit) || 100, 1), 500));
  }

  @Roles(Role.ADMIN)
  @Get('all/claims')
  allClaims() {
    return this.carvior.findAllClaims();
  }

  @Roles(Role.ADMIN)
  @Get('all/reviews')
  allReviews() {
    return this.carvior.findAllReviews();
  }

  @Roles(Role.ADMIN)
  @Get('all/excluded-drivers')
  allExcluded() {
    return this.carvior.findAllExcluded();
  }
}

@Module({
  // 신규 접수를 그 상사 화면에 띄우려면 소켓이 필요하다(intake.controller).
  imports: [RealtimeModule],
  controllers: [CarviorController, InternalIntakeController],
  providers: [CarviorService],
  // 매입 관리가 계약을 일괄로 끌어다 쓴다.
  exports: [CarviorService],
})
export class CarviorModule {}
