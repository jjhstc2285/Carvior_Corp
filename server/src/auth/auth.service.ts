import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthProvider, Employee, Role, SignupStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { employeeListCacheKey } from '../employees/employees.service';
import { RedisService } from '../redis/redis.service';
import { StorageService } from '../storage/storage.service';
import { TenantClientRegistry } from '../tenants/tenant-client.registry';
import { currentTenantId, isPlatformOperator, requireTenantId, runForTenant } from '../tenants/tenant-context';
import { TenantProvisionerService } from '../tenants/tenant-provisioner.service';
import { TelegramService } from '../telegram/telegram.module';
import { CarviorService, type CarviorUserLookup } from '../carvior/carvior.module';
import { digitsOf, isValidBizNumber } from '../common/biz-number';
import { normalizeCompanyName } from './company-name';
import type { ChangePasswordDto, LoginDto, SocialLoginDto } from './dto/login.dto';
import type {
  ApproveOwnerSignupDto,
  OwnerSignupDto,
  OwnerSignupStatusDto,
  RejectOwnerSignupDto,
  ReviewSignupDto,
  SignupDto,
} from './dto/signup.dto';
import { parseModules } from '../tenants/tenant.const';

/** 아직 직원과 연결 안 된 소셜 계정 — 연결 단계를 태운다. */
export interface SocialLoginPending {
  linked: false;
  pendingToken: string;
}

/**
 * carvior 소속을 보고 가입 신청까지 대신 올려 둔 경우.
 *
 * 연결 단계를 태우지 않는다 — 연결할 직원 자체가 아직 없다. 화면은 "대표님 승인을
 * 기다려 주세요"만 보여주면 된다.
 */
export interface SocialLoginApplied {
  linked: false;
  applied: true;
  shopName: string;
}

export interface LoginResult {
  accessToken: string;
  user: {
    id: string;
    name: string;
    position: string;
    role: Role;
    provider: AuthProvider | null;
    linked: boolean;
    /**
     * 카비어 운영자인가 — 상사 개설 신청함·전체보기를 화면에서 가리는 데 쓴다.
     *
     * ⚠ 화면에서 가리는 건 안내지 자물쇠가 아니다. 서버가 같은 걸 다시 본다.
     */
    platformOperator: boolean;
    /**
     * 차량 정보를 고칠 수 있는가 — 상사매물에서 단추를 띄울지 가른다.
     *
     * ⚠ 화면에서 가리는 건 안내지 자물쇠가 아니다. 서버가 같은 걸 다시 본다.
     */
    vehicleEditor: boolean;
    /**
     * 소속 상사와 켜져 있는 모듈.
     *
     * 프론트가 이걸로 메뉴를 가른다 — 1번 상사는 22개를 다 쓰고, 신규 상사에게 주는 v1은
     * 사람·일정·소통 8개뿐이다. 코드에 상사 이름을 박지 않으려고 로그인 응답에 실어 보낸다.
     */
    tenant: {
      id: number;
      code: string;
      name: string;
      modules: string[];
      /** 상사 제 간판. 안 올렸으면 null — 그때는 카비어 마크와 기본 대문을 쓴다. */
      logoUrl: string | null;
      coverUrl: string | null;
    };
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
    /** 상사 명단·개설 신청·로그인 색인 — 상사와 무관하게 늘 같은 DB 를 본다. */
    private readonly control: ControlPrismaService,
    private readonly registry: TenantClientRegistry,
    /** 상사를 실제로 여는 쪽 — DB 만들기·마이그레이션·대표 계정이 저기 들어 있다. */
    private readonly provisioner: TenantProvisionerService,
    /** 상사 개설 신청이 들어온 걸 카비어 운영방에 알린다. */
    private readonly telegram: TelegramService,
    /** carvior.store 에 이미 계신 분인지 물어본다 — 소셜 로그인 연동에 쓴다. */
    private readonly carvior: CarviorService,
  ) {}

  /**
   * 상사를 열고 닫는 자리는 **카비어 운영자만** 들어온다.
   *
   * @Roles(Role.ADMIN) 만으로는 모자라다. 상사마다 대표님이 ADMIN 이라서, 그대로 두면
   * 2번 상사 대표님이 상사 개설 신청함을 열어 남의 사업자등록증을 보고 3번 상사까지
   * 열 수 있다.
   *
   * ⚠ 전에는 "1번 상사인가"로 갈랐다. 그런데 1번은 애니원모터스다 — 카비어 운영자와
   *   한 상사를 같이 쓰고 있어서, 카비어에 전체보기를 주면 애니원이 남의 상사 검차와
   *   평가사 클레임을 같이 보게 된다. 그래서 **사람 줄의 표시**로 바꿨다
   *   (Employee.platformOperator).
   *
   * 컨트롤러가 아니라 서비스에서 막는 이유: 나중에 같은 일을 하는 길이 하나 더 생겨도
   * 여기를 지나가게 되어 있다. 데코레이터는 새 길에 붙이는 걸 잊는다.
   */
  private guardPlatformAdmin(): void {
    if (!isPlatformOperator()) {
      throw new ForbiddenException('카비어 운영자만 쓸 수 있는 기능입니다.');
    }
  }

  // ── 상사 가리기 ───────────────────────────────

  /**
   * 로그인 수단으로 "어느 상사 사람인가"를 가린다.
   *
   * 아이디·비번만 받은 요청은 어느 상사 DB 를 뒤질지 모른다. 색인에서 찾고,
   * 없으면 **상사가 하나뿐일 때만** 그것으로 친다.
   *
   * 이 되돌이가 안전한 이유: 상사가 둘이 되는 순간 soleTenantId() 가 null 을 주고
   * 여기서 거절한다. 즉 스스로 멈춘다 — 아무 상사나 골라 주는 일이 생기지 않는다.
   */
  private async tenantForAuthKey(authKey: string): Promise<number> {
    const found = await this.control.loginDirectory.findUnique({
      where: { authKey },
      select: { tenantId: true },
    });
    if (found) return found.tenantId;

    const sole = await this.registry.soleTenantId();
    if (sole == null) {
      // 상사가 둘 이상인데 색인에 없다 = 어느 상사 사람인지 알 길이 없다.
      throw new UnauthorizedException('아이디 또는 비밀번호가 올바르지 않습니다.');
    }
    return sole;
  }

  /**
   * 색인에 한 줄 적어 둔다(이미 있으면 갱신).
   *
   * 로그인에 성공했는데 색인에 없었다면 그때 채워 넣는다 — 상사가 하나일 때 넘어간
   * 사람들이 둘째 상사가 생긴 뒤에 못 들어오는 일이 없게. 스스로 아문다.
   */
  private async indexLogin(authKey: string, tenantId: number, employeeId: string): Promise<void> {
    try {
      await this.control.loginDirectory.upsert({
        where: { authKey },
        create: { authKey, tenantId, employeeId },
        update: { tenantId, employeeId },
      });
    } catch (e) {
      // 색인을 못 적었다고 로그인을 막지 않는다 — 다음 로그인에서 다시 시도한다.
      // (다만 남겨야 한다. 이게 계속 찍히면 둘째 상사를 열기 전에 봐야 한다)
      this.logger.warn(`로그인 색인을 적지 못했습니다(${authKey}): ${(e as Error).message}`);
    }
  }

  // ── 회원가입 신청 ──────────────────────────────

  /**
   * 가입 신청.
   *
   * 여기서는 Employee 를 만들지 않는다 — 승인 전 신청까지 직원 명단에 섞이면
   * 출퇴근·정산 화면의 담당자 목록이 오염된다. 승인될 때 만든다.
   *
   * 비밀번호는 이 시점에 이미 해시한다. 승인을 기다리는 동안에도 평문이 남지 않게.
   */
  async signup(dto: SignupDto) {
    /*
      어느 상사에 넣을 신청인가.

      지금 가입 화면에는 상사를 고르는 칸이 없다 — 상사가 하나뿐이라 물을 필요가 없었다.
      상사가 둘이 되면 물어야 하고, 묻기 전까지는 **받지 않는 편이 맞다.** 아무 상사에나
      넣어 두면 엉뚱한 상사 관리자 화면에 남의 신청이 뜬다.
    */
    const tenantId = await this.tenantToJoin(dto.shopCode);
    return runForTenant(tenantId, () => this.signupInTenant(dto));
  }

  /**
   * 가입 신청이 들어갈 상사.
   *
   * 고른 상사가 있으면 그 상사, 없으면 **상사가 하나뿐일 때만** 그것으로 친다.
   * (화면은 상사가 둘 이상일 때만 고르는 칸을 보여준다 — 하나뿐인 동안 물어봐야
   * 답이 하나인 질문이다)
   */
  private async tenantToJoin(shopCode?: string): Promise<number> {
    const code = shopCode?.trim().toLowerCase();
    if (code) {
      const shop = await this.control.tenant.findUnique({
        where: { code },
        select: { id: true, active: true },
      });
      if (!shop?.active) throw new BadRequestException('선택하신 상사를 찾을 수 없습니다.');
      return shop.id;
    }

    const sole = await this.registry.soleTenantId();
    if (sole == null) {
      throw new BadRequestException('어느 상사로 가입하실지 골라 주세요.');
    }
    return sole;
  }

  private async signupInTenant(dto: SignupDto) {
    const loginId = dto.loginId.trim().toLowerCase();

    /*
      이미 쓰는 아이디인지 — 세 군데를 봐야 한다.

      색인(LoginDirectory)까지 보는 이유: 주소를 하나로 쓰기 때문에 아이디는 **전 상사를
      통틀어** 유일해야 한다. 이 상사 DB 만 보고 받아 주면, 승인하는 순간 색인에 못 넣고
      (PRIMARY KEY 충돌) 그 사람은 영영 로그인을 못 한다.
    */
    const [taken, pending, indexed] = await Promise.all([
      this.prisma.employee.findUnique({ where: { loginId }, select: { id: true } }),
      this.prisma.signupRequest.findUnique({ where: { loginId }, select: { id: true, status: true } }),
      this.control.loginDirectory.findUnique({ where: { authKey: `local:${loginId}` }, select: { authKey: true } }),
    ]);
    if (taken || indexed || (pending && pending.status !== SignupStatus.REJECTED)) {
      throw new BadRequestException('이미 사용 중인 아이디입니다.');
    }

    // 반려된 아이디로 다시 신청하는 경우가 있어 옛 신청은 치운다.
    if (pending) await this.prisma.signupRequest.delete({ where: { id: pending.id } });

    await this.prisma.signupRequest.create({
      data: {
        loginId,
        passwordHash: await bcrypt.hash(dto.password, 12),
        name: dto.name.trim(),
        position: dto.position?.trim() ?? '',
        department: dto.department ?? '',
        phone: dto.phone?.trim() ?? '',
      },
    });

    // 비밀번호는 물론 신청 id도 돌려주지 않는다 — 승인 전에는 알 게 없다.
    return { ok: true };
  }

  /**
   * 가입 화면에 뿌릴 상사 목록 — 로그인 전이라 열려 있다.
   *
   * 내보내는 건 코드와 상호뿐이다. 상사 수와 상호가 드러나는 건 맞는데, 가리려면
   * 직원이 상사 코드를 외워서 치게 해야 하고 그러면 오타 한 번에 "가입이 안 된다"가 된다.
   * 어차피 간판과 상호는 공개된 정보다 — 가려서 지키는 것보다 잃는 게 크다.
   */
  /*
    carviorCompany 도 같이 내보낸다.

    carvior.store 계정 설정의 "소속" 칸이 이 목록에서 고르게 되어 있다. 직원이 손으로
    치면 띄어쓰기 하나로 매칭이 깨지는데, 그게 조용한 실패라서 제일 나쁘다 —
    화면에는 아무 말이 없고 비즈로 넘어가야 비로소 "소속을 못 찾겠다"가 뜬다.

    상호명 자체는 가려야 할 값이 아니다(로그인 화면에서 이미 보인다).
  */
  async listShops() {
    const rows = await this.control.tenant.findMany({
      where: { active: true },
      select: { code: true, name: true, carviorCompany: true },
      orderBy: { name: 'asc' },
    });
    return rows;
  }

  // ── 상사 개설 신청 ────────────────────────────

  /**
   * 상사 개설 신청.
   *
   * 여기서 Tenant 를 만들지 않는다. 56개 모델에 상사 구분이 없어서, 두 번째 상사가
   * 생기는 순간 출퇴근·정산·상담이 서로 섞여 보인다. 신청만 받아 두고 사람이 연다.
   *
   * 계정도 만들지 않으므로 비밀번호를 받지 않는다 — 받아 둘 곳이 없는 비밀번호를
   * 입력시키는 것은 묻지 않아도 될 것을 묻는 일이다.
   */
  async ownerSignup(dto: OwnerSignupDto, file: Express.Multer.File | undefined, ip: string) {
    // 로그인 전에 파일까지 받는 자리다. 한 아이피가 끝없이 밀어 넣지 못하게 먼저 센다.
    await this.guardOwnerSignupRate(ip);

    if (!file) {
      throw new BadRequestException('사업자등록증 사본을 첨부해 주세요.');
    }

    // 번호는 숫자만 남겨 둔다. 같은 번호를 010-1234-5678 로도, 01012345678 로도 적는다.
    const phone = dto.phone.replace(/[^0-9]/g, '');
    // 사업자등록번호도 같은 이유로 숫자만 남긴다 — 000-00-00000 과 0000000000 을 같게 본다.
    const bizNumber = digitsOf(dto.bizNumber);

    /*
      열 자리를 세는 것으로는 모자라 **국세청 검증식**까지 본다.

      이 번호는 나중에 상사를 가리키는 열쇠가 된다(Tenant.carviorBizNumber ↔ carvior
      User.businessNumber). 한 자리가 틀려도 상사는 멀쩡히 열리고, 몇 주 뒤 직원분이
      카카오로 들어오려다 소속이 안 붙는다 — 그때는 아무도 번호 오타를 의심하지 않는다.
      적는 자리에서 잡는 수밖에 없다.
    */
    if (!isValidBizNumber(bizNumber)) {
      throw new BadRequestException(
        '사업자등록번호를 다시 확인해 주세요. 열 자리가 맞지 않습니다 — 사업자등록증에 적힌 번호 그대로 입력해 주세요.',
      );
    }

    // 상사 개설 신청은 상사가 아직 없을 때 들어온다 — 상사 DB 가 아니라 명단 DB 에 쌓는다.
    const pending = await this.control.ownerSignupRequest.findFirst({
      // 번호를 바꿔 다시 넣는 것까지 막는다 — 전화번호만 보면 같은 상사가 두 줄이 되고,
      // 운영자는 어느 쪽이 진짜인지 모른 채 둘 다 열어 볼 수밖에 없다.
      where: { status: SignupStatus.PENDING, OR: [{ phone }, { bizNumber }] },
      select: { id: true },
    });
    // 두 번 눌렀다고 두 번 쌓지 않는다. 어차피 전화 한 번이면 될 일이다.
    if (pending) {
      throw new BadRequestException('이미 접수된 신청이 있습니다. 곧 연락드리겠습니다.');
    }

    // 파일을 먼저 올리고 그 키를 줄에 적는다. 거꾸로 하면 파일이 실패했을 때
    // 사업자등록증이 없는 줄이 남고, 관리자는 "첨부했다는데 없다"를 보게 된다.
    const bizLicenseKey = await this.storage.savePrivate(file, 'biz-license');

    await this.control.ownerSignupRequest.create({
      data: {
        shopName: dto.shopName.trim(),
        ownerName: dto.ownerName.trim(),
        phone,
        bizNumber,
        taxEmail: dto.taxEmail.trim(),
        bizLicenseKey,
        region: dto.region?.trim() ?? '',
        headcount: dto.headcount?.trim() ?? '',
        memo: dto.memo?.trim() ?? '',
      },
    });

    /*
      운영방에 알린다.

      이게 없으면 신청이 들어온 걸 아무도 모른다. 신청하신 분께는 "곧 연락드리겠습니다"
      라고 해 놓고, 실제로는 누군가 카비어 어드민을 열어 볼 때까지 그냥 쌓여 있었다.
      상사 하나 여는 데 며칠이 걸리면 그 상사는 안 온다.

      사업자등록번호는 안 적는다 — 전화를 걸 때 필요한 건 상호와 번호지 등록번호가 아니고,
      방에 남는 글은 지워도 사람 기억에는 남는다.
    */
    this.telegram.notifyOps(
      [
        '🏠 <b>상사 개설 신청</b>',
        `상호: ${dto.shopName.trim()}`,
        `대표: ${dto.ownerName.trim()}`,
        `연락처: ${phone}`,
        dto.region?.trim() ? `지역: ${dto.region.trim()}` : '',
        dto.headcount?.trim() ? `인원: ${dto.headcount.trim()}` : '',
        '',
        '카비어 어드민 > 상사 개설 신청에서 사업자등록증을 확인하고 열어 주세요.',
      ]
        .filter(Boolean)
        .join('\n'),
    );

    return { ok: true };
  }

  /**
   * 로그인 전 신청 횟수 제한.
   *
   * 이 자리는 @Public 이고 파일까지 받는다. 막아 두지 않으면 한 아이피가 6MB 짜리를
   * 계속 밀어 넣을 수 있다(번호별 중복 차단은 번호를 바꾸면 피해진다).
   *
   * 레디스가 죽어 있으면 통과시킨다 — 캐시가 죽었다고 정상 신청까지 막으면,
   * 막아서 얻는 것보다 잃는 게 크다. 그 경우에도 중복 차단은 그대로 돈다.
   */
  private async guardOwnerSignupRate(ip: string) {
    await this.guardRate('owner-signup', ip, 5, '신청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.');
  }

  /**
   * 한 아이피가 한 시간에 몇 번까지 — 로그인 전에 열어 둔 자리를 세는 공통 자물쇠.
   *
   * 레디스가 죽으면 세지 못하는데, 그렇다고 신청을 막지는 않는다. 못 세는 것보다
   * 신청하러 온 대표님이 못 들어오는 쪽이 비싸다.
   */
  private async guardRate(bucket: string, ip: string, perHour: number, message: string) {
    const key = `${bucket}:ip:${ip || 'unknown'}`;
    try {
      const n = await this.redis.client.incr(key);
      if (n === 1) await this.redis.client.expire(key, 3600);
      if (n > perHour) throw new BadRequestException(message);
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      // 레디스 문제는 신청을 막을 이유가 아니다.
    }
  }

  /**
   * 내 신청이 어떻게 됐는지 — 로그인 전에 본인이 물어보는 자리.
   *
   * 없으면 신청하고 나서 **깜깜하다.** 접수 알림 한 번을 보고 끝이고, 며칠 뒤에
   * 궁금해져도 확인할 길이 없어서 전화를 거는 수밖에 없다. 반려된 경우는 더 나쁘다 —
   * 반려 사유는 DB 에만 적히고 신청하신 분은 영영 모른 채 기다린다.
   *
   * ⚠ 연락처 + 사업자등록번호가 **둘 다** 맞아야 내준다. 연락처 하나면 아무 번호나
   *   넣어 보며 남의 상호·지역·진행 상태를 긁을 수 있다.
   * ⚠ 사업자등록증·세금계산서 이메일·메모는 내보내지 않는다. 본인 확인이 두 값뿐이라
   *   그 이상을 돌려주면 확인 강도에 비해 내주는 것이 많아진다.
   */
  async ownerSignupStatus(dto: OwnerSignupStatusDto, ip: string) {
    await this.guardRate('owner-signup-status', ip, 20, '조회가 너무 잦습니다. 잠시 후 다시 시도해 주세요.');

    const phone = digitsOf(dto.phone);
    const bizNumber = digitsOf(dto.bizNumber);

    const row = await this.control.ownerSignupRequest.findFirst({
      where: { phone, bizNumber },
      orderBy: { createdAt: 'desc' },
      select: {
        shopName: true,
        ownerName: true,
        status: true,
        reviewNote: true,
        reviewedAt: true,
        createdAt: true,
        tenantId: true,
      },
    });

    if (!row) {
      throw new NotFoundException(
        '그 연락처와 사업자등록번호로 들어온 신청이 없습니다. 적으신 번호를 다시 확인해 주시거나 070-4138-2017 로 전화 주세요.',
      );
    }

    return {
      shopName: row.shopName,
      ownerName: row.ownerName,
      status: row.status,
      // 열렸는지는 상사 번호가 적혔는지로 본다 — 승인 도중에 끊기면 상태만 바뀌어 있을 수 있다.
      opened: row.tenantId != null,
      reviewNote: row.status === SignupStatus.REJECTED ? (row.reviewNote ?? null) : null,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
    };
  }

  /**
   * 들어온 상사 개설 신청.
   *
   * ⚠ bizLicenseKey 는 내려보내지 않는다. 키 자체로는 아무것도 못 열지만,
   *   내려보내 두면 다음 사람이 그걸로 주소를 만들려 들게 된다.
   *   첨부가 있는지만 알려주고, 내용은 /auth/owner-signups/:id/license 로 받는다.
   */
  async listOwnerSignups(status?: SignupStatus) {
    this.guardPlatformAdmin();
    const rows = await this.control.ownerSignupRequest.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(({ bizLicenseKey, ...rest }) => ({ ...rest, hasBizLicense: Boolean(bizLicenseKey) }));
  }

  /**
   * 사업자등록증 사본을 꺼낸다 — 관리자만 부른다(컨트롤러에서 막는다).
   *
   * 공개 주소를 만들어 주지 않고 서버가 내용을 직접 들고 온다. 사업자등록증에는
   * 대표자 성명·주소·등록번호가 같이 찍혀 있어서, 주소가 한 번 새면 로그인과
   * 무관하게 열리기 때문이다.
   */
  async ownerSignupLicense(id: string) {
    this.guardPlatformAdmin();
    const row = await this.control.ownerSignupRequest.findUnique({
      where: { id },
      select: { bizLicenseKey: true, shopName: true },
    });
    if (!row?.bizLicenseKey) throw new NotFoundException('첨부된 사업자등록증이 없습니다.');

    const file = await this.storage.readPrivate(row.bizLicenseKey);
    if (!file) throw new NotFoundException('사업자등록증 파일을 찾지 못했습니다.');

    return file;
  }

  /**
   * 상사 개설 승인 — **여기서 상사가 실제로 열린다.**
   *
   * 하는 일은 provisioner 에 있다(DB 만들기 → 마이그레이션 → 대표 계정 → 색인).
   * 여기서는 누가 눌러도 되는지, 어떤 신청인지만 가린다.
   *
   * ⚠ 수십 초 걸린다. 마이그레이션 140개를 새 DB 에 처음부터 도는 일이라 어쩔 수 없다.
   *   중간에 끊겨도 다시 누르면 이어 한다(신청서에 상사 번호를 적어 둔다).
   */
  async approveOwnerSignup(id: string, dto: ApproveOwnerSignupDto) {
    this.guardPlatformAdmin();

    const req = await this.control.ownerSignupRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('상사 개설 신청을 찾을 수 없습니다.');
    if (req.status === SignupStatus.REJECTED) {
      throw new BadRequestException('반려한 신청입니다. 다시 열려면 신청을 새로 받아 주세요.');
    }

    const opened = await this.provisioner.open(
      id,
      {
        code: dto.code,
        name: dto.name,
        ownerLoginId: dto.ownerLoginId,
        carviorCompany: dto.carviorCompany,
      },
      { shopName: req.shopName, ownerName: req.ownerName },
    );

    await this.control.ownerSignupRequest.update({
      where: { id },
      data: { status: SignupStatus.APPROVED, reviewedAt: new Date() },
    });

    return opened;
  }

  /** 상사 개설 반려 — 상사도 계정도 만들지 않는다. */
  async rejectOwnerSignup(id: string, dto: RejectOwnerSignupDto) {
    this.guardPlatformAdmin();

    const req = await this.control.ownerSignupRequest.findUnique({
      where: { id },
      select: { status: true, tenantId: true },
    });
    if (!req) throw new NotFoundException('상사 개설 신청을 찾을 수 없습니다.');
    // 이미 열어 놓고 반려하면 상사는 살아 있는데 신청만 반려로 남는다 — 그 어긋남을 막는다.
    if (req.tenantId != null) {
      throw new BadRequestException('이미 상사를 연 신청입니다. 반려하려면 상사부터 닫아야 합니다.');
    }

    await this.control.ownerSignupRequest.update({
      where: { id },
      data: { status: SignupStatus.REJECTED, reviewedAt: new Date(), reviewNote: dto.note ?? null },
    });
    return { id, status: SignupStatus.REJECTED };
  }

  /**
   * 대표님 임시 비밀번호 재발급.
   *
   * 승인이 수십 초 걸려서, 브라우저가 먼저 포기하면 상사는 열렸는데 비밀번호만 아무도
   * 모르는 상태가 된다. 그때 전화를 받고 할 수 있는 일이 이거다.
   */
  async resetOwnerPassword(id: string) {
    this.guardPlatformAdmin();

    const req = await this.control.ownerSignupRequest.findUnique({
      where: { id },
      select: { tenantId: true },
    });
    if (req?.tenantId == null) throw new BadRequestException('아직 상사를 열지 않은 신청입니다.');

    return this.provisioner.resetOwnerPassword(req.tenantId);
  }

  /** 관리자 화면의 대기 목록. 해시는 절대 내려보내지 않는다. */
  /**
   * 가입 신청 목록.
   *
   * 같은 이름의 퇴사자가 있으면 알려준다. 퇴사자는 로그인이 막히지만 새 아이디로
   * 다시 신청하면 새 계정이 만들어져 그대로 들어온다. 막지는 않는다 — 재입사도 있고
   * 동명이인도 있다. 승인하는 사람이 알고 누르게만 한다.
   */
  async listSignups(status?: SignupStatus) {
    const rows = await this.prisma.signupRequest.findMany({
      where: status ? { status } : {},
      select: {
        id: true,
        loginId: true,
        name: true,
        position: true,
        department: true,
        phone: true,
        /** 카카오로 들어오신 분은 loginId 가 없다. 화면이 이걸로 가린다. */
        provider: true,
        /** carvior 에서 적어 오신 상호 — "우리 직원이 맞나"를 보실 근거다. */
        carviorCompany: true,
        status: true,
        reviewedAt: true,
        reviewNote: true,
        createdAt: true,
        // 지문 자체는 안 주고 '있는지'만 알려준다 — 화면은 단말 등록 여부만 정하면 된다.
      },
      orderBy: { createdAt: 'desc' },
    });

    const pendingNames = rows.filter((r) => r.status === SignupStatus.PENDING).map((r) => r.name);
    if (pendingNames.length === 0) return rows.map((r) => ({ ...r, formerEmployee: false }));

    const former = await this.prisma.employee.findMany({
      where: { name: { in: pendingNames }, active: false },
      select: { name: true },
    });
    const formerNames = new Set(former.map((e) => e.name));

    return rows.map((r) => ({ ...r, formerEmployee: formerNames.has(r.name) }));
  }

  /**
   * 승인/반려.
   *
   * 승인하면 그때 계정이 만들어진다.
   * 단말 키는 여기서 만들어도 신청자 브라우저에 전할 방법이 없다 —
   * 그래서 지문만 심어두고, 그 PC에서 사무실 안에서 로그인할 때 키가 내려가게 둔다
   * (attendance 의 단말 되찾기가 그 통로다).
   */
  async reviewSignup(id: string, dto: ReviewSignupDto) {
    const req = await this.prisma.signupRequest.findUnique({ where: { id } });
    if (!req) throw new NotFoundException('가입 신청을 찾을 수 없습니다.');
    if (req.status !== SignupStatus.PENDING) {
      throw new BadRequestException('이미 처리된 신청입니다.');
    }

    if (dto.action === 'reject') {
      return this.prisma.signupRequest.update({
        where: { id },
        data: { status: SignupStatus.REJECTED, reviewedAt: new Date(), reviewNote: dto.note ?? null },
        select: { id: true, status: true },
      });
    }

    /*
      대기하는 사이에 같은 사람이 이미 들어와 있을 수 있다.

      아이디로 온 신청과 카카오로 온 신청은 겹치는 기준이 다르다 — 아이디 신청에는
      loginId 가, 소셜 신청에는 provider+providerId 가 있고 서로 비어 있다.
      한쪽만 보면 다른 쪽이 유일키 충돌로 터진다(승인 누르다 오류를 본다).
    */
    if (req.loginId) {
      const taken = await this.prisma.employee.findUnique({
        where: { loginId: req.loginId },
        select: { id: true },
      });
      if (taken) throw new BadRequestException('이미 사용 중인 아이디입니다. 신청을 반려해 주세요.');
    } else if (req.provider && req.providerId) {
      const taken = await this.prisma.employee.findUnique({
        where: { provider_providerId: { provider: req.provider, providerId: req.providerId } },
        select: { id: true },
      });
      if (taken) throw new BadRequestException('이미 직원으로 등록된 계정입니다. 신청을 반려해 주세요.');
    } else {
      // 로그인할 방법이 하나도 없는 신청 — 승인해 봐야 못 들어온다.
      throw new BadRequestException('로그인 수단이 없는 신청입니다. 반려하고 다시 신청받아 주세요.');
    }

    // 승인한 관리자가 속한 상사 = 이 직원이 들어갈 상사.
    const tenantId = requireTenantId();

    const created = await this.prisma.$transaction(async (tx) => {
      const employee = await tx.employee.create({
        data: {
          name: req.name,
          position: req.position || '사원',
          department: req.department || null,
          role: Role.EMPLOYEE,
          active: true,
          /*
            로그인 수단은 신청서에 적힌 것을 그대로 옮긴다.

            아이디로 신청하셨으면 LOCAL + 아이디·비밀번호, 카카오로 들어오셨으면
            그 계정을 그대로 단다. 전에는 LOCAL 로 못박아 둬서, 소셜 신청을 승인하면
            provider 가 LOCAL 인데 비밀번호가 없는 — 아무 방법으로도 못 들어오는
            계정이 만들어졌을 것이다.
          */
          ...(req.loginId
            ? {
                provider: AuthProvider.LOCAL,
                loginId: req.loginId,
                passwordHash: req.passwordHash,
              }
            : {
                provider: req.provider,
                providerId: req.providerId,
              }),
          /*
            상사를 박아 둔다.

            상사마다 DB 가 갈렸으니 이 칸은 없어도 될 것 같지만, 로그인 토큰의 tid 를
            여기서 읽는다(issue()). 기본값 1 로 두면 2번 상사 직원의 토큰에 1 이 실려
            나가서 애니원 자료를 보게 된다.
          */
          tenantId,
          ...(req.phone ? { phones: { create: [{ number: req.phone, sortOrder: 0 }] } } : {}),
        },
        select: { id: true, loginId: true, provider: true, providerId: true },
      });

      await tx.signupRequest.update({
        where: { id },
        data: { status: SignupStatus.APPROVED, reviewedAt: new Date(), reviewNote: dto.note ?? null },
      });
      return employee;
    });

    /*
      색인에 올린다 — 이게 없으면 방금 승인한 사람이 로그인을 못 한다.

      ⚠ 트랜잭션 밖이다. 색인은 **다른 DB**(명단 DB)에 있어서 같은 트랜잭션으로 묶을 수
        없다. 그래서 여기서 실패하면 직원은 생겼는데 색인만 없는 상태가 된다 —
        그 경우를 위해 로그인 쪽에 "상사가 하나뿐이면 그것으로 치고 색인을 메꾼다"를 둬서
        스스로 아물게 했다. 상사가 둘 이상이면 아물지 않으니 경고 로그를 봐야 한다.
    */
    if (created.loginId) {
      await this.indexLogin(`local:${created.loginId}`, tenantId, created.id);
    } else if (created.provider && created.providerId) {
      // 소셜은 `KAKAO:<계정번호>` 꼴이다(LoginDirectory 주석 참고).
      await this.indexLogin(`${created.provider}:${created.providerId}`, tenantId, created.id);
    }

    // 명단이 캐시돼 있어 안 비우면 방금 승인한 사람이 화면에 안 뜬다.
    // 열쇠를 글자로 적어 두면 저쪽에서 바뀌었을 때 조용히 안 지워진다 — 같은 함수를 쓴다.
    await this.redis.del(employeeListCacheKey());
    return { id, status: SignupStatus.APPROVED };
  }

  private async issue(employee: Employee): Promise<LoginResult> {
    // 모듈 구성은 상사마다 다르다. 토큰에 담지 않고 매번 읽는다 — 모듈을 켜 줬는데
    // 다시 로그인해야 보이면, 그걸 "안 켜졌다"로 받아들인다.
    const tenant = await this.control.tenant.findUnique({
      where: { id: employee.tenantId },
      select: { id: true, code: true, name: true, modules: true, active: true, logoUrl: true, coverUrl: true },
    });
    if (!tenant || !tenant.active) {
      throw new UnauthorizedException('사용할 수 없는 상사 계정입니다. 카비어 담당자에게 문의해 주세요.');
    }

    return {
      // tid = 이 사람이 어느 상사인가. 상사마다 DB 가 갈려서, 토큰 검사(jwt.strategy)가
      // 직원을 읽기 전에 어느 DB 인지부터 정해져야 한다. 그 값이 여기서 실려 나간다.
      accessToken: this.jwt.sign({ sub: employee.id, tid: employee.tenantId }),
      user: {
        id: employee.id,
        name: employee.name,
        position: employee.position,
        role: employee.role,
        provider: employee.provider,
        linked: true,
        platformOperator: employee.platformOperator,
        vehicleEditor: employee.vehicleEditor,
        tenant: {
          id: tenant.id,
          code: tenant.code,
          name: tenant.name,
          modules: parseModules(tenant.modules),
          logoUrl: tenant.logoUrl ?? null,
          coverUrl: tenant.coverUrl ?? null,
        },
      },
    };
  }

  /**
   * 관리자 계정 로그인.
   *
   * 상사마다 DB 가 갈려서, 직원을 읽기 전에 **어느 상사인지부터** 가려야 한다.
   * 색인에서 찾고(없으면 상사가 하나뿐일 때만 그것으로), 그 상사 DB 에서 직원을 읽는다.
   */
  async login({ loginId, password }: LoginDto): Promise<LoginResult> {
    const authKey = `local:${loginId}`;
    const tenantId = await this.tenantForAuthKey(authKey);

    return runForTenant(tenantId, async () => {
      const employee = await this.prisma.employee.findUnique({ where: { loginId } });

      // 아이디가 틀렸는지 비밀번호가 틀렸는지 구분해서 알려주지 않는다(계정 존재 여부 노출 방지).
      if (!employee?.passwordHash || !(await bcrypt.compare(password, employee.passwordHash))) {
        throw new UnauthorizedException('아이디 또는 비밀번호가 올바르지 않습니다.');
      }
      if (!employee.active) {
        throw new UnauthorizedException('사용할 수 없는 계정입니다.');
      }

      // 색인에 없어서 "상사가 하나뿐" 규칙으로 들어온 경우를 여기서 메꾼다.
      await this.indexLogin(authKey, employee.tenantId, employee.id);
      return this.issue(employee);
    });
  }

  /**
   * 소셜 로그인.
   *
   * 이미 사내 직원과 연결된 소셜 계정이면 바로 토큰을 주고,
   * 처음 들어온 계정이면 linked:false 로 돌려보내 직원 연결 단계를 태운다.
   */
  async socialLogin(dto: SocialLoginDto): Promise<LoginResult | SocialLoginPending | SocialLoginApplied> {
    const provider = dto.provider as AuthProvider;
    const authKey = `${provider}:${dto.providerId}`;

    /*
      세 갈래다. 순서가 중요하다.

       1) 색인에 있는 계정 — 전에 들어온 적이 있다. 그 상사에서 찾아 들여보낸다.
       2) 모르는 계정 — carvior.store 에 물어본다. 소속이 등록된 상사와 맞으면,
          딜러 승인까지 난 분은 바로 넣어 드리고 아니면 신청서를 채워 올린다.
       3) carvior 로도 모르겠으면 — 상사가 하나뿐일 때만 직원 연결 단계로 보낸다.

      2)를 1)보다 뒤에 두는 이유: 이미 들어오던 분을 carvior 쪽 사정으로 다시
      판단하면 안 된다. 저쪽에서 딜러 승인이 취소되는 날 멀쩡히 쓰던 분이 막힌다.
    */
    const known = await this.control.loginDirectory.findUnique({
      where: { authKey },
      select: { tenantId: true },
    });
    if (known) {
      return runForTenant(known.tenantId, async () => {
        const employee = await this.prisma.employee.findUnique({
          where: { provider_providerId: { provider, providerId: dto.providerId } },
        });
        if (employee) return this.issueSocial(authKey, employee);
        // 색인은 있는데 직원이 없다 — 지워진 계정이다. 다시 연결하게 둔다.
        return this.pendingLink(provider, dto, known.tenantId);
      });
    }

    const joined = await this.joinFromCarvior(provider, dto, authKey);
    if (joined) return joined;

    /*
      여기까지 왔으면 우리도 carvior 도 모르는 계정이다.

      상사가 하나뿐인 동안에는 그 상사로 친다 — 색인이 빠진 채로 넘어온 분들이
      여기로 떨어지기 때문에, 직원이 있으면 찾아서 색인을 메꾼다(스스로 아문다).
      상사가 둘 이상이면 어느 상사 사람인지 알 길이 없으니 거절한다.
    */
    const sole = await this.registry.soleTenantId();
    if (sole == null) {
      throw new UnauthorizedException(
        '카비어에 등록된 소속이 없어 어느 상사인지 알 수 없습니다. 가입 화면에서 상사를 골라 신청해 주세요.',
      );
    }
    return runForTenant(sole, async () => {
      const employee = await this.prisma.employee.findUnique({
        where: { provider_providerId: { provider, providerId: dto.providerId } },
      });
      if (employee) return this.issueSocial(authKey, employee);
      return this.pendingLink(provider, dto, sole);
    });
  }

  /** 소셜로 들어온 직원을 들여보내고 색인을 맞춰 둔다. */
  private async issueSocial(authKey: string, employee: Employee): Promise<LoginResult> {
    if (!employee.active) throw new UnauthorizedException('사용할 수 없는 계정입니다.');
    await this.indexLogin(authKey, employee.tenantId, employee.id);
    return this.issue(employee);
  }

  /**
   * 직원 연결 단계에서만 쓸 수 있는 단기 토큰.
   *
   * tid 를 같이 담는다. 연결 단계(linkEmployee)도 어느 상사 DB 에서 직원을 찾을지
   * 알아야 하는데, 그때는 아이디도 색인도 없어서 이 토큰 말고는 단서가 없다.
   */
  private pendingLink(provider: AuthProvider, dto: SocialLoginDto, tenantId: number): SocialLoginPending {
    const pendingToken = this.jwt.sign(
      { provider, providerId: dto.providerId, name: dto.name, pending: true, tid: tenantId },
      { expiresIn: '10m' },
    );
    return { linked: false, pendingToken };
  }

  /**
   * carvior.store 소속을 보고 상사 가입 신청을 올려 둔다.
   *
   * **바로 들여보내지 않는다. 대표님이 "우리 직원 맞다"를 누르셔야 들어오신다.**
   *
   * 전에는 딜러 승인(dealerStatus=approved)까지 난 분은 승인 없이 바로 직원으로
   * 만들었다. 저쪽에서 사업자등록증을 보고 승인한 분이니 더 볼 게 없다고 봤는데,
   * 그 승인이 말해 주는 것은 **그분이 딜러라는 것**이지 **이 상사 직원이라는 것**이
   * 아니다. 소속(carvior 의 companyName)은 본인이 직접 치는 글자라, 상호만 맞춰 적으면
   * 퇴사자도 남의 상사 직원도 그대로 통과했다 — 들어오는 순간 그 상사 검차·정산·
   * 작업일지가 통째로 보인다. 되돌리려면 대표님이 알아채야 하는데 알 길이 없었다.
   *
   * 그래서 이름·연락처·소속을 채운 신청서만 올려 둔다(대표님 화면에 상호가 같이
   * 보인다 — SignupApprovals). 한 단계 늘지만, 틀렸을 때 되돌릴 수 있는 쪽이다.
   * 경리·세차·탁송처럼 애초에 딜러가 아닌 분들도 같은 길로 들어오신다.
   *
   * 소속은 **상호 글자**로 맞춘다(Tenant.carviorCompany ↔ carvior 의 companyName).
   * 그 글자는 카비어 운영자만 적는다 — 대표님이 직접 적게 두면 남의 상호를 적어 넣고
   * 그 상사 사람을 받아 버릴 수 있다.
   *
   * 못 찾으면 null 을 준다. 부르는 쪽이 기존 길(직원 연결 단계)로 이어간다.
   */
  private async joinFromCarvior(
    provider: AuthProvider,
    dto: SocialLoginDto,
    authKey: string,
  ): Promise<LoginResult | SocialLoginApplied | null> {
    // carvior 쪽 provider 는 소문자다(kakao/naver). 안 맞추면 전부 "모르는 사람"이 된다.
    const found = await this.carvior.lookupUser(provider.toLowerCase(), dto.providerId);
    if (!found?.found) return null;
    return this.joinWithCarviorProfile(found, provider, dto.providerId, authKey, dto.name);
  }

  /**
   * carvior 에서 받아온 사람 정보를 들고 상사에 붙인다.
   *
   * 들어오는 길이 둘이라 몸통만 따로 뺐다 — biz 에서 소셜로 누르신 경우와,
   * carvior.store 에서 표를 들고 넘어오신 경우. 어느 쪽이든 그다음은 똑같다.
   */
  private async joinWithCarviorProfile(
    found: CarviorUserLookup,
    provider: AuthProvider,
    providerId: string,
    authKey: string,
    fallbackName?: string,
  ): Promise<LoginResult | SocialLoginApplied | null> {
    const dto = { providerId, name: fallbackName } as SocialLoginDto;

    /*
      소속을 가리는 열쇠가 둘이다 — 사업자등록번호가 먼저, 상호가 나중.

      상호만 보던 때의 문제: 저쪽 상호는 딜러 신청하실 때 직접 치신 글자라, 같은 상사
      분들끼리도 "애니원모터스", "애니원 모터스", "(주)애니원모터스" 로 제각각이다.
      깎아서 비교해도 "애니원모터스 강남점" 처럼 적으신 분은 못 맞추는데, 그 실패가
      조용하다 — 화면에는 "신청이 올라갔습니다" 만 뜨고 왜 자동으로 안 붙었는지
      아무도 모른다. 사업자등록번호는 나라가 매긴 유일값이라 흔들리지 않는다.

      DB 에 조건을 거는 대신 전부 읽어다 코드에서 거른다. 상사 수가 많아야 수십이고,
      깎는 규칙을 SQL 로 옮기면 두 군데가 갈려서 한쪽만 고치는 날이 온다.
    */
    const digits = (found.businessNumber ?? '').replace(/[^0-9]/g, '');
    // 열 자리가 안 되면 없는 것으로 본다 — 덜 친 값으로 맞추면 엉뚱한 상사에 붙는다.
    const myBizNo = digits.length >= 10 ? digits : '';

    const company = (found.companyName ?? '').trim();
    const target = company ? normalizeCompanyName(company) : '';
    // 둘 다 없으면 가릴 근거가 없다.
    if (!myBizNo && !target) return null;

    const shops = await this.control.tenant.findMany({
      where: { active: true },
      select: { id: true, name: true, carviorCompany: true, carviorBizNumber: true },
    });
    const bizNoOf = (t: { carviorBizNumber: string | null }) => (t.carviorBizNumber ?? '').replace(/[^0-9]/g, '');

    // ① 사업자등록번호로 맞춰 본다.
    let matched = myBizNo ? shops.filter((t) => bizNoOf(t) === myBizNo) : [];

    /*
      ② 번호로 못 찾으면 상호로 맞춘다 — 번호를 안 적어 둔 상사가 아직 있다
         (1번 상사처럼 신청서 없이 생긴 줄). 다만 **번호가 적혀 있는데 다른 번호인**
         상사는 빼 둔다. 상호는 맞는데 번호가 다르다면 이름만 같은 다른 상사이거나
         어느 한쪽을 잘못 적은 것이고, 어느 쪽이든 조용히 넣을 일은 아니다.

      carviorCompany 가 적혀 있으면 그것만 본다 — 상사가 직접 걸어 둔 값이 이름보다
      앞선다. 안 그러면 "애니원모터스" 로 걸어 둔 상사가 옛 이름으로도 열린다.

      carviorCompany 가 비어 있는 상사를 `name` 으로도 맞추는 이유 — carvior.store
      계정 설정의 소속 칸은 등록된 상사 목록에서 고르게 되어 있는데, 그 목록은
      carviorCompany 가 비어 있으면 **상사 이름을 대신 내보낸다**(carvior-back 의
      BizService.shopNames). 여기서 carviorCompany 있는 상사만 보면 목록에 떠 있는데
      고르면 안 되는 이름이 섞인다 — 고르신 분께는 "소속으로 열려 있는 상사를 찾지
      못했습니다" 만 뜨고, 왜 그런지 알 길이 없다. 목록이 내보낸 값은 전부 맞아야 한다.
    */
    if (!matched.length && target) {
      matched = shops.filter((t) => {
        const theirs = bizNoOf(t);
        if (myBizNo && theirs && theirs !== myBizNo) return false;
        return t.carviorCompany?.trim()
          ? normalizeCompanyName(t.carviorCompany) === target
          : normalizeCompanyName(t.name) === target;
      });
    }

    if (matched.length > 1) {
      /*
        두 상사가 같은 상호를 걸어 뒀다 — 찍어서 한쪽에 넣으면 안 된다.
        남의 상사 자료를 보게 되는 쪽이라, 조용히 고르느니 안 넣는 게 맞다.
        카비어 운영자가 소속명을 고쳐 줘야 풀린다.
      */
      this.logger.warn(
        `carvior 소속 '${company || `사업자등록번호 ${myBizNo}`}' 에 상사가 둘 이상 걸려 있습니다(${matched
          .map((t) => t.name)
          .join(', ')}). 자동 가입을 건너뜁니다.`,
      );
      return null;
    }
    const shop = matched[0];
    if (!shop) return null;

    const name = (found.name ?? dto.name ?? '').trim().slice(0, 30);
    const phone = (found.phone ?? '').replace(/[^0-9]/g, '').slice(0, 20);

    return runForTenant(shop.id, async () => {
      /*
        먼저 직원이 이미 있는지 본다.

        색인만 빠진 채 넘어온 분이 여기로 들어올 수 있다. 그걸 안 보고 만들면
        같은 사람이 두 줄이 되는데, provider+providerId 가 유일키라 그 순간
        터진다 — 로그인하려다 오류를 보게 된다.
      */
      const existing = await this.prisma.employee.findUnique({
        where: { provider_providerId: { provider, providerId: dto.providerId } },
      });
      if (existing) return this.issueSocial(authKey, existing);

      /*
        딜러 승인 여부로 가르지 않는다 — 어느 쪽이든 신청서를 올려 둔다.

        승인이 말해 주는 것은 "딜러가 맞다" 이지 "이 상사 사람이 맞다" 가 아니다.
        상호는 본인이 치는 글자라, 그걸로 바로 들여보내면 틀렸을 때 대표님이
        알아챌 자리가 없다(이미 다 보인 뒤다). 대표님 화면에 상호를 같이 띄워
        한 번 누르시게 하는 편이 한 단계 더 걸려도 맞다.

        딜러 승인 여부 자체는 신청서에 안 담는다 — 담을 칸이 없고, 상호와 연락처만
        있어도 대표님은 "우리 직원 맞다" 를 판단하실 수 있다.
      */
      // 신청서를 채워 올려 둔다.
      const already = await this.prisma.signupRequest.findUnique({
        where: { provider_providerId: { provider, providerId: dto.providerId } },
        select: { id: true, status: true },
      });

      if (!already) {
        await this.prisma.signupRequest.create({
          data: { provider, providerId: dto.providerId, name: name || '이름 미상', phone, carviorCompany: company },
        });
      } else if (already.status === SignupStatus.REJECTED) {
        /*
          반려된 분이 다시 들어오셨다 — 다시 대기로 올린다.

          아이디로 신청하는 길도 반려된 아이디로 다시 신청할 수 있게 해 뒀다.
          재입사도 있고 대표님이 잘못 누르시는 일도 있어서, 영영 막는 쪽이 더 나쁘다.
        */
        await this.prisma.signupRequest.update({
          where: { id: already.id },
          data: {
            name: name || '이름 미상',
            phone,
            carviorCompany: company,
            status: SignupStatus.PENDING,
            reviewedAt: null,
            reviewNote: null,
          },
        });
      } else {
        /*
          이미 대기 중이거나(두 번 누르심) 승인됐는데 직원이 없다(지워짐).
          이름·연락처만 최신으로 맞춰 두고 상태는 건드리지 않는다 — 승인된 줄을
          조용히 대기로 되돌리면 대표님이 눌렀던 일이 사라진다.
        */
        await this.prisma.signupRequest.update({
          where: { id: already.id },
          data: { name: name || '이름 미상', phone, carviorCompany: company },
        });
      }

      return { linked: false, applied: true, shopName: shop.name };
    });
  }
  /**
   * carvior.store 에서 표를 들고 넘어오신 분을 들여보낸다.
   *
   * 저쪽에 이미 로그인해 계신 분이라 여기서 또 로그인하실 이유가 없다. 마이페이지
   * 메뉴의 "카비어 비즈"를 누르시면 90초짜리 표가 주소 뒤(#)에 실려 넘어오고,
   * 화면이 그걸 떼어 여기로 보낸다.
   *
   * 가리는 열쇠는 **carvior 회원번호**다(`CARVIOR:<번호>`). 저쪽 로그인 수단을
   * 따라가면 이메일로 가입하신 분은 붙일 열쇠가 없어서 받아 드릴 수가 없다.
   */
  async carviorLogin(token: string): Promise<LoginResult | SocialLoginApplied> {
    const found = await this.carvior.verifyHandoff(token);
    if (!found?.found || !found.userId) {
      throw new UnauthorizedException('로그인 정보가 만료되었습니다. 카비어에서 다시 눌러 주세요.');
    }

    const provider = AuthProvider.CARVIOR;
    const providerId = String(found.userId);
    const authKey = `${provider}:${providerId}`;

    /*
      이미 들어오신 적이 있으면 색인이 알고 있다 — 그 상사로 바로 들여보낸다.
      carvior 쪽 소속이 나중에 바뀌어도 쓰던 분이 막히면 안 된다.
    */
    const known = await this.control.loginDirectory.findUnique({
      where: { authKey },
      select: { tenantId: true },
    });
    if (known) {
      const employee = await runForTenant(known.tenantId, () =>
        this.prisma.employee.findUnique({ where: { provider_providerId: { provider, providerId } } }),
      );
      if (employee) return runForTenant(known.tenantId, () => this.issueSocial(authKey, employee));
    }

    const joined = await this.joinWithCarviorProfile(found, provider, providerId, authKey, found.name);
    if (joined) return joined;

    /*
      붙일 상사가 없다. 여기서 "다시 로그인하세요"를 띄우면 안 된다 — 로그인은 됐고,
      우리가 그분 소속을 모르는 것뿐이다. 무엇을 하셔야 하는지로 말한다.
    */
    const why = (found.companyName ?? '').trim()
      ? `카비어에 적어 두신 소속('${(found.companyName ?? '').trim()}')으로 열려 있는 상사를 찾지 못했습니다.`
      : '카비어에 소속(상호)이 적혀 있지 않습니다.';
    throw new UnauthorizedException(`${why} 대표님께 문의하시거나, 가입 화면에서 상사를 골라 신청해 주세요.`);
  }

  /** 소셜 계정을 사내 직원과 연결 */
  async linkEmployee(pendingToken: string, employeeId: string): Promise<LoginResult> {
    let payload: { provider: AuthProvider; providerId: string; pending?: boolean; tid?: number };
    try {
      payload = this.jwt.verify(pendingToken);
    } catch {
      throw new UnauthorizedException('연결 시간이 만료되었습니다. 다시 로그인해 주세요.');
    }
    if (!payload.pending) throw new BadRequestException('잘못된 요청입니다.');

    // 어느 상사 DB 에서 직원을 찾을지는 이 토큰에만 적혀 있다(소셜 연결 단계에는
    // 아이디도 색인도 없다). 없으면 상사가 하나뿐일 때만 그것으로 친다.
    const tenantId = payload.tid ?? (await this.registry.soleTenantId());
    if (tenantId == null) throw new UnauthorizedException('다시 로그인해 주세요.');

    return runForTenant(tenantId, async () => {
      const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
      if (!employee) throw new NotFoundException('해당 직원을 찾을 수 없습니다.');
      if (employee.providerId) {
        throw new BadRequestException('이미 다른 소셜 계정과 연결된 직원입니다.');
      }

      const updated = await this.prisma.employee.update({
        where: { id: employeeId },
        data: { provider: payload.provider, providerId: payload.providerId },
      });
      // 이제 이 소셜 계정으로도 들어오므로 색인에 올려 둔다.
      await this.indexLogin(`${payload.provider}:${payload.providerId}`, updated.tenantId, updated.id);
      return this.issue(updated);
    });
  }

  async changePassword(employeeId: string, dto: ChangePasswordDto): Promise<void> {
    const employee = await this.prisma.employee.findUnique({ where: { id: employeeId } });
    if (!employee?.passwordHash) {
      throw new BadRequestException('비밀번호를 쓰지 않는 계정입니다.');
    }
    if (!(await bcrypt.compare(dto.currentPassword, employee.passwordHash))) {
      throw new UnauthorizedException('현재 비밀번호가 올바르지 않습니다.');
    }
    await this.prisma.employee.update({
      where: { id: employeeId },
      data: { passwordHash: await bcrypt.hash(dto.newPassword, 12) },
    });
  }

  /**
   * 새로고침했을 때 내 정보를 다시 읽는 길.
   *
   * ⚠ **로그인 응답과 같은 모양이어야 한다.** 전에는 여기서 tenant 를 빼먹었다.
   *   그래서 로그인 직후에는 상호와 로고가 보이다가, 새로고침하는 순간(프론트가
   *   이걸로 사람을 다시 세운다) tenant 가 통째로 없어져서 간판이 기본값으로
   *   돌아갔다. 상사 설정에서 로고를 바꾼 뒤에도 마찬가지였다 — 바꾸고 나서
   *   화면을 맞추려고 부르는 게 바로 이 길이라, 저장은 됐는데 화면만 그대로였다.
   *   모듈 구성도 같이 날아가서 메뉴가 흔들릴 자리였다.
   */
  async me(employeeId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true,
        name: true,
        position: true,
        department: true,
        role: true,
        provider: true,
        tenantId: true,
        platformOperator: true,
        vehicleEditor: true,
        phones: { select: { number: true }, orderBy: { sortOrder: 'asc' } },
      },
    });
    if (!employee) throw new NotFoundException('계정을 찾을 수 없습니다.');

    const tenant = await this.control.tenant.findUnique({
      where: { id: employee.tenantId },
      select: { id: true, code: true, name: true, modules: true, logoUrl: true, coverUrl: true },
    });

    const { tenantId: _tenantId, ...rest } = employee;
    return {
      ...rest,
      phones: employee.phones.map((p) => p.number),
      linked: true,
      // 상사 줄을 못 읽어도 내 정보는 돌려준다 — 간판만 기본값이 되지, 로그인이 풀리진 않는다
      tenant: tenant
        ? {
            id: tenant.id,
            code: tenant.code,
            name: tenant.name,
            modules: parseModules(tenant.modules),
            logoUrl: tenant.logoUrl ?? null,
            coverUrl: tenant.coverUrl ?? null,
          }
        : null,
    };
  }
}
