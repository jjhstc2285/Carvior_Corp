import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Role, AuthProvider } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { makeTempPassword } from '../auth/temp-password';
import { encryptSecret, secretsEnabled } from '../common/secret.util';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantClientRegistry } from './tenant-client.registry';
import { runForTenant } from './tenant-context';
import { V1_MODULES_CSV } from './tenant.const';

const run = promisify(execFile);

export interface OpenShopInput {
  /** 상사 코드 — 발주사 코드(carvior 의 booking.source)와 같은 값이어야 한다. */
  code: string;
  /** 사이드바·서류에 찍히는 상호. 비우면 신청서의 상사 이름을 쓴다. */
  name?: string;
  /** 대표님 로그인 아이디. 전 상사를 통틀어 유일해야 한다. */
  ownerLoginId: string;
  /**
   * carvior.store 에서 이 상사를 가리키는 상호(저쪽 회원의 companyName 과 맞춘다).
   * 비워 두면 소셜 연동만 안 될 뿐 상사는 정상으로 열린다.
   */
  carviorCompany?: string;
}

/** 신청서에서 그대로 가져다 쓰는 값 — 관리자가 다시 입력할 이유가 없는 것들. */
export interface SignupFacts {
  shopName: string;
  ownerName: string;
}

export interface OpenShopResult {
  tenantId: number;
  code: string;
  dbName: string;
  loginId: string;
  /**
   * 임시 비밀번호. 이 응답에만 실려 나가고 어디에도 저장하지 않는다.
   *
   * null 이면 **대표님 계정이 이미 있었다**는 뜻이다(중간에 끊겨서 다시 누른 경우).
   * 그때 새 비밀번호를 지어서 알려주면, 쓰지도 않는 값을 전화로 불러 주게 된다 —
   * 이미 알려준 비밀번호가 멀쩡히 살아 있기 때문이다. 필요하면 재발급을 따로 누른다.
   */
  tempPassword: string | null;
}

/**
 * 상사를 여는 일 — DB 를 만들고, 표를 세우고, 대표님 계정을 넣는다.
 *
 * 왜 한 덩어리로 묶여 있나 — 이 다섯 단계는 하나라도 빠지면 "승인은 됐는데 못 쓴다" 가
 * 된다. 나눠 두면 어디까지 됐는지 사람이 기억해야 하고, 그 기억이 틀리면 상사가 둘 생긴다.
 *
 * ⚠ 중간에 끊겨도 **다시 눌러서 이어 할 수 있게** 만들었다. 마이그레이션 140개를 도는
 *   데 수십 초가 걸려서, 아파치 프록시나 브라우저가 먼저 포기하는 일이 실제로 생긴다.
 *   그래서 모든 단계가 "이미 돼 있으면 건너뛴다" 로 돼 있고, 열린 상사 번호를 신청서에
 *   적어 둔다(OwnerSignupRequest.tenantId).
 */
@Injectable()
export class TenantProvisionerService {
  private readonly logger = new Logger(TenantProvisionerService.name);

  /** 같은 신청을 두 번 누르는 걸 막는다. pm2 가 단일 프로세스라(fork) 이걸로 충분하다. */
  private readonly opening = new Set<string>();

  constructor(
    private readonly control: ControlPrismaService,
    private readonly prisma: PrismaService,
    private readonly registry: TenantClientRegistry,
    private readonly config: ConfigService,
  ) {}

  async open(requestId: string, input: OpenShopInput, req: SignupFacts): Promise<OpenShopResult> {
    if (this.opening.has(requestId)) {
      throw new BadRequestException('이 신청은 지금 여는 중입니다. 1~2분 뒤 목록을 새로고침해 주세요.');
    }
    this.opening.add(requestId);
    try {
      return await this.openOnce(requestId, input, req);
    } finally {
      this.opening.delete(requestId);
    }
  }

  private async openOnce(requestId: string, input: OpenShopInput, req: SignupFacts): Promise<OpenShopResult> {
    const code = input.code.trim().toLowerCase();
    const loginId = input.ownerLoginId.trim().toLowerCase();
    const name = (input.name ?? req.shopName).trim() || req.shopName;

    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(code)) {
      throw new BadRequestException('상사 코드는 영문 소문자·숫자·- 조합 2~40자여야 합니다.');
    }
    if (!/^[a-z0-9._-]{4,20}$/.test(loginId)) {
      throw new BadRequestException('대표님 아이디는 영문 소문자·숫자·(._-) 조합 4~20자여야 합니다.');
    }

    // ① 상사 줄부터. active:false 로 만든다 — DB 가 준비되기 전에 열린 것으로 세면
    //    singleTenant() 가 먼저 꺼져서 아직 멀쩡한 1번 상사 사람들이 미리 로그아웃된다.
    const tenant = await this.tenantRowFor(requestId, code, name, input.carviorCompany);
    const dbName = tenant.dbName;

    // 아이디가 다른 상사에서 이미 쓰이고 있으면 여기서 멈춘다. 주소를 하나로 쓰기 때문에
    // 아이디는 전 상사를 통틀어 유일해야 하고(LoginDirectory 의 PRIMARY KEY),
    // 나중에 걸리면 DB 까지 다 만들어 놓고 대표님 계정만 못 만드는 꼴이 된다.
    const indexed = await this.control.loginDirectory.findUnique({
      where: { authKey: `local:${loginId}` },
      select: { tenantId: true },
    });
    if (indexed && indexed.tenantId !== tenant.id) {
      throw new BadRequestException(`'${loginId}' 는 다른 상사에서 쓰고 있는 아이디입니다. 다른 아이디로 정해 주세요.`);
    }

    // ② 빈 DB 를 만든다.
    await this.createDatabase(dbName);

    // ③ 표를 세운다(마이그레이션 140개). 여기가 제일 오래 걸린다.
    await this.migrate(dbName);

    // ④ 한글이 안 깨지는 DB 인지 확인한다. 여기서 막지 않으면 상담 메모와 상호가
    //    물음표로 들어가고, 그건 한참 뒤에 사람이 발견한다.
    await this.assertUtf8mb4(dbName);

    // ⑤ 이제부터 이 상사 DB 에 쓸 수 있다. 아직 active:false 라 로그인에는 안 잡힌다.
    this.registry.register(tenant.id, dbName, false);
    const tempPassword = makeTempPassword();
    const owner = await this.seedOwner(tenant.id, {
      loginId,
      passwordHash: await bcrypt.hash(tempPassword, 12),
      ownerName: req.ownerName,
      code,
      name,
    });

    // ⑥ 카비어 검차 열쇠를 받아 둔다. 실패해도 상사는 연다 — 출퇴근·상담은 검차와
    //    상관없이 쓸 수 있어야 하고, 열쇠는 나중에 다시 받을 수 있다.
    await this.issueCarviorKeys(tenant.id, code, name);

    // ⑦ 문을 연다 — 색인에 올리고(이게 없으면 로그인 때 어느 상사인지 못 찾는다),
    //    상사를 active 로 바꾸고, 메모리 명단에도 반영한다.
    await this.control.loginDirectory.upsert({
      where: { authKey: `local:${loginId}` },
      create: { authKey: `local:${loginId}`, tenantId: tenant.id, employeeId: owner.id },
      update: { tenantId: tenant.id, employeeId: owner.id },
    });
    await this.control.tenant.update({ where: { id: tenant.id }, data: { active: true } });
    this.registry.register(tenant.id, dbName, true);

    this.logger.log(`${tenant.id}번 상사 '${name}'(${code}) 열림 — 대표 아이디 ${loginId}`);
    return { tenantId: tenant.id, code, dbName, loginId, tempPassword: owner.created ? tempPassword : null };
  }

  /**
   * 이 상사 몫의 카비어 파트너 열쇠를 받아 Tenant 줄에 적는다.
   *
   * 왜 상사를 열 때 하나 — .env 의 CARVIOR_CLIENT_ID 는 한 벌뿐이다. 그대로 두면
   * 두 번째 상사가 첫 상사의 열쇠로 카비어를 부르게 되어서, 남의 검차 목록이 보이고
   * 진단비가 남의 앞으로 올라간다. 사람이 손으로 발급받아 .env 를 고치는 길은 애초에
   * 막혀 있다(한 벌이라 고치는 순간 앞 상사가 끊긴다).
   *
   * 저쪽 발급 API 가 **발주사 계정(User company={코드})도 같이 만들어 준다.** 그게
   * 없으면 접수는 저장되는데 자동배정·평가사 알림이 조용히 건너뛰어진다.
   *
   * 실패해도 던지지 않는다 — 상사를 여는 다섯 단계를 이미 지난 뒤라, 여기서 던지면
   * "DB 도 계정도 다 만들어졌는데 안 열린 상사" 가 남는다. 다시 누르면 여기만 다시 한다.
   */
  private async issueCarviorKeys(tenantId: number, code: string, name: string): Promise<void> {
    const adminKey = this.config.get<string>('CARVIOR_PARTNER_ADMIN_KEY', '').trim();
    const baseUrl = this.config.get<string>('CARVIOR_BASE_URL', 'https://carvior.store');

    if (!adminKey) {
      this.logger.warn(
        `${code}: CARVIOR_PARTNER_ADMIN_KEY 가 없어 검차 열쇠를 못 받았습니다. ` +
          '이 상사는 검차 메뉴가 "연동이 열려 있지 않습니다" 로 막힙니다.',
      );
      return;
    }
    if (!secretsEnabled()) {
      this.logger.warn(`${code}: BIZ_SECRET_KEY 가 없어 받은 시크릿을 저장할 수 없습니다.`);
      return;
    }

    const already = await this.control.tenant.findUnique({
      where: { id: tenantId },
      select: { carviorClientId: true, carviorClientSecret: true },
    });
    if (already?.carviorClientId && already.carviorClientSecret) return;

    try {
      const issued = await this.callCarvior(baseUrl, adminKey, code, name);
      await this.control.tenant.update({
        where: { id: tenantId },
        data: {
          carviorClientId: issued.clientId,
          carviorClientSecret: encryptSecret(issued.clientSecret),
        },
      });
      this.logger.log(
        `${code}: 카비어 검차 열쇠 발급 완료` +
          (issued.partnerAccountReady ? '' : ' — ⚠ 발주사 계정이 없습니다(자동배정 안 됨)'),
      );
    } catch (e) {
      this.logger.error(`${code}: 카비어 검차 열쇠를 받지 못했습니다 — ${(e as Error).message}`);
    }
  }

  /**
   * 발급을 친다. 이미 발급된 코드면(409) **재발급으로 돌린다.**
   *
   * 시크릿은 발급 응답에서 **한 번만** 나오고 저쪽은 해시만 갖는다. 그래서 "저쪽엔
   * 있는데 우리에겐 없는" 상태는 재발급 말고 푸는 길이 없다 — 앞선 시도가 저장 직전에
   * 끊긴 경우가 정확히 그 상태다.
   */
  private async callCarvior(
    baseUrl: string,
    adminKey: string,
    code: string,
    name: string,
  ): Promise<{ clientId: string; clientSecret: string; partnerAccountReady?: boolean }> {
    const headers = { 'Content-Type': 'application/json', 'x-internal-key': adminKey };
    const timeout = AbortSignal.timeout(20_000);

    const res = await fetch(`${baseUrl}/api/v1/partner-api/admin/clients`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, name }),
      signal: timeout,
    });
    if (res.ok) {
      return (await res.json()) as { clientId: string; clientSecret: string; partnerAccountReady?: boolean };
    }
    if (res.status !== 409) {
      throw new Error(`발급 거절 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }

    const rotated = await fetch(`${baseUrl}/api/v1/partner-api/admin/clients/${code}/rotate`, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!rotated.ok) {
      throw new Error(`재발급 거절 ${rotated.status}: ${(await rotated.text()).slice(0, 200)}`);
    }
    return (await rotated.json()) as { clientId: string; clientSecret: string };
  }

  /**
   * 이 신청의 상사 줄을 가져온다. 없으면 만든다.
   *
   * 신청서에 상사 번호를 적어 두는 게 핵심이다 — 다시 눌렀을 때 그 번호로 이어 하지
   * 않으면 상사가 두 개 생긴다. 번호를 먼저 받아야 DB 이름을 깎을 수 있어서, 줄을 만들고
   * 나서 dbName 을 채우는 두 단계로 나뉜다.
   */
  private async tenantRowFor(requestId: string, code: string, name: string, carviorCompany?: string) {
    const req = await this.control.ownerSignupRequest.findUnique({
      where: { id: requestId },
      select: { tenantId: true, bizNumber: true },
    });

    /*
      사업자등록번호를 상사 줄에 같이 적어 둔다.

      소속을 맞추는 열쇠로 상호보다 이것이 먼저다(auth.service 의 joinWithCarviorProfile).
      관리자가 따로 칠 칸을 만들지 않는 이유 — 신청서에 이미 받아 뒀고, 사람이 다시
      치면 오타가 들어가서 맞출 수 있던 것까지 못 맞추게 된다.

      숫자만 남긴다. 신청서에는 하이픈을 넣어 치신 분도 있고 아닌 분도 있어서,
      그대로 두면 같은 번호가 두 가지 모양이 된다. 열 자리가 안 되면 안 적는다 —
      덜 친 값을 적어 두면 엉뚱한 상사와 맞을 수 있다.
    */
    const digits = (req?.bizNumber ?? '').replace(/[^0-9]/g, '');
    const bizNumber = digits.length >= 10 ? digits.slice(0, 20) : '';

    if (req?.tenantId != null) {
      const existing = await this.control.tenant.findUnique({ where: { id: req.tenantId } });
      // 줄이 사라졌을 리는 없지만, 없으면 이어 할 근거가 없으니 멈춘다.
      if (!existing) throw new BadRequestException('이 신청으로 열던 상사를 찾을 수 없습니다. 카비어 개발자에게 알려 주세요.');

      /*
        이어 하는 길에서도 코드와 상호를 다시 받아 둔다.

        첫 시도에서 코드를 잘못 쳤는데 뒤쪽(마이그레이션)에서 실패한 경우, 다시 누를 때
        고친 코드가 먹어야 한다. 안 그러면 화면에는 고친 코드를 쳐 놓고 실제로는 옛 코드로
        열려서, 검차 주문이 "미등록 발주사"로 떨어지는 걸 한참 뒤에 알게 된다.
      */
      const clash = await this.control.tenant.findUnique({ where: { code }, select: { id: true } });
      if (clash && clash.id !== existing.id) {
        throw new BadRequestException(`'${code}' 코드를 쓰는 상사가 이미 있습니다.`);
      }
      return this.control.tenant.update({
        where: { id: existing.id },
        data: {
          code,
          name,
          dbName: existing.dbName || dbNameForTenant(existing.id),
          /*
            빈 값으로 덮지 않는다.

            이어 하는 길에서 소속명 칸을 비워 두고 다시 누르는 일이 있는데, 그때
            덮어 버리면 첫 시도에 적어 둔 소속명이 조용히 사라진다 — 그러면 연동만
            안 되고 화면에는 아무 문제가 없어서 알 길이 없다.
          */
          ...(carviorCompany?.trim() ? { carviorCompany: carviorCompany.trim() } : {}),
          ...(bizNumber ? { carviorBizNumber: bizNumber } : {}),
        },
      });
    }

    const taken = await this.control.tenant.findUnique({ where: { code }, select: { id: true } });
    if (taken) throw new BadRequestException(`'${code}' 코드를 쓰는 상사가 이미 있습니다.`);

    const created = await this.control.tenant.create({
      // modules 는 v1 고정이다 — 정산·주차장처럼 상사마다 양식이 다른 것은 빼고 준다
      // (tenant.const.ts 의 V1_MODULES 주석 참고). 열고 나서 켜 주는 건 언제든 된다.
      data: {
        code,
        name,
        modules: V1_MODULES_CSV,
        dbName: '',
        active: false,
        carviorCompany: carviorCompany?.trim() || null,
        carviorBizNumber: bizNumber || null,
      },
    });
    const withDb = await this.control.tenant.update({
      where: { id: created.id },
      data: { dbName: dbNameForTenant(created.id) },
    });
    await this.control.ownerSignupRequest.update({
      where: { id: requestId },
      data: { tenantId: created.id },
    });
    return withDb;
  }

  /**
   * 빈 DB 를 만든다.
   *
   * ⚠ 실패해도 멈추지 않는다. MySQL 은 CREATE DATABASE 를 prepared statement 로 받아주지
   *   않을 수 있는데(허용 문장 목록에 없다), Prisma 의 raw 질의는 그 길로 나간다.
   *   그래서 여기서 막히면 **prisma migrate 가 대신 만들게** 둔다 — 없는 DB 에 붙으면
   *   마이그레이션 엔진이 먼저 만들고 들어간다. 길이 둘이라 하나가 막혀도 열린다.
   *
   *   어느 길로 만들어졌든 문자셋은 뒤에서 확인한다(assertUtf8mb4). 둘 다 실패했으면
   *   마이그레이션이 접속 단계에서 터지므로 조용히 넘어가는 경우는 없다.
   *
   * 이름에 바깥 입력이 섞이지 않는다 — 상사 번호로 우리가 깎는다(dbNameForTenant).
   */
  private async createDatabase(dbName: string): Promise<void> {
    try {
      await this.control.$executeRawUnsafe(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      );
      this.logger.log(`${dbName} DB 를 만들었습니다.`);
    } catch (e) {
      this.logger.warn(
        `${dbName} 를 직접 만들지 못했습니다 — prisma 가 만들도록 둡니다: ${(e as Error).message}`,
      );
    }
  }

  /**
   * 이 DB 가 utf8mb4 인가.
   *
   * prisma 가 대신 만든 경우를 대비한 확인이다. 상사 자료는 전부 한글이라 문자셋이
   * 어긋나면 상호·상담 메모가 물음표로 들어가고, 그건 되돌릴 수 없다 — 들어가기 전에 막는다.
   */
  private async assertUtf8mb4(dbName: string): Promise<void> {
    const rows = await this.control.$queryRawUnsafe<{ charset: string }[]>(
      'SELECT DEFAULT_CHARACTER_SET_NAME AS charset FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
      dbName,
    );
    const charset = rows[0]?.charset;
    if (!charset) {
      throw new BadRequestException(`${dbName} DB 가 만들어지지 않았습니다. 서버 로그를 확인해 주세요.`);
    }
    if (charset !== 'utf8mb4') {
      throw new BadRequestException(
        `${dbName} 의 문자셋이 ${charset} 입니다. 한글이 깨지므로 열지 않았습니다 — utf8mb4 로 다시 만들어야 합니다.`,
      );
    }
  }

  /**
   * 새 DB 에 표를 세운다 — `prisma migrate deploy` 를 그 DB 에 대고 돌린다.
   *
   * 왜 자식 프로세스인가: 마이그레이션을 적용하는 건 Prisma **CLI** 의 일이고
   * @prisma/client 로는 할 수 없다. 스키마를 손으로 베껴 쓰는 방법도 있지만, 그러면
   * 상사마다 표 구조가 미묘하게 달라지는 날이 반드시 온다 — 마이그레이션 기록
   * (_prisma_migrations)까지 그대로 들어가야 다음 배포가 이 상사에도 이어 돈다.
   *
   * ⚠ prisma CLI 는 devDependencies 에 있다. 서버에서 `npm ci --omit=dev` 로 설치하면
   *   여기서 멈춘다 — deploy.sh 는 일부러 그냥 `npm ci` 를 쓴다.
   */
  private async migrate(dbName: string): Promise<void> {
    const serverRoot = resolve(__dirname, '..', '..');
    const cli = join(serverRoot, 'node_modules', 'prisma', 'build', 'index.js');
    if (!existsSync(cli)) {
      throw new BadRequestException(
        'prisma CLI 가 없어 상사 DB 를 만들 수 없습니다. 서버에서 server 폴더에 `npm ci` 를 돌려 주세요(--omit=dev 금지).',
      );
    }

    const started = Date.now();
    try {
      await run(process.execPath, [cli, 'migrate', 'deploy', '--schema', join(serverRoot, 'prisma', 'schema.prisma')], {
        cwd: serverRoot,
        env: {
          ...process.env,
          // dotenv 는 이미 들어 있는 환경변수를 덮지 않는다 — 그래서 .env 의 DATABASE_URL
          // 이 있어도 이 값이 이긴다. (덮었다면 애니원 DB 에 다시 돌 뻔했다)
          DATABASE_URL: this.registry.urlFor(dbName),
          PRISMA_HIDE_UPDATE_MESSAGE: '1',
        },
        timeout: 10 * 60 * 1000,
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string };
      const detail = (err.stderr || err.stdout || err.message || '').trim().slice(-600);
      this.logger.error(`${dbName} 마이그레이션 실패: ${detail}`);
      throw new BadRequestException(`상사 DB 를 만들다 실패했습니다. 다시 눌러 보고, 또 실패하면 서버 로그를 확인해 주세요.`);
    }
    this.logger.log(`${dbName} 마이그레이션 완료 — ${Math.round((Date.now() - started) / 1000)}초`);
  }

  /**
   * 새 상사 DB 에 상사 줄과 대표님 계정을 넣는다.
   *
   * ⚠ 새 DB 에도 Tenant 표가 서고, 마이그레이션이 1번(애니원) 줄을 넣어 둔다 —
   *   140개를 그대로 돌리니 당연하다. 그 줄을 남겨 두면 Employee.tenantId 의 외래키가
   *   2번을 가리킬 수 없어서 대표님 계정부터 안 들어간다. 그래서 이 DB 의 주인 한 줄로
   *   갈아 끼운다(직원이 이미 있으면 건드리지 않는다 — 다시 누른 경우다).
   */
  private async seedOwner(
    tenantId: number,
    o: { loginId: string; passwordHash: string; ownerName: string; code: string; name: string },
  ): Promise<{ id: string; created: boolean }> {
    return runForTenant(tenantId, async () => {
      const already = await this.prisma.employee.count();
      if (already === 0) {
        await this.prisma.tenant.deleteMany({ where: { id: { not: tenantId } } });
      }
      await this.prisma.tenant.upsert({
        where: { id: tenantId },
        create: { id: tenantId, code: o.code, name: o.name, modules: V1_MODULES_CSV },
        update: { code: o.code, name: o.name },
      });

      const existing = await this.prisma.employee.findUnique({
        where: { loginId: o.loginId },
        select: { id: true },
      });
      if (existing) return { id: existing.id, created: false };

      const created = await this.prisma.employee.create({
        data: {
          name: o.ownerName,
          position: '대표',
          role: Role.ADMIN,
          active: true,
          provider: AuthProvider.LOCAL,
          loginId: o.loginId,
          passwordHash: o.passwordHash,
          tenantId,
        },
        select: { id: true },
      });
      return { id: created.id, created: true };
    });
  }

  /**
   * 대표님 임시 비밀번호를 다시 발급한다.
   *
   * 왜 필요한가 — 승인은 DB 를 만들고 마이그레이션 140개를 도느라 수십 초가 걸린다.
   * 그 사이 브라우저나 프록시가 먼저 포기하면 상사는 멀쩡히 열렸는데 **비밀번호만
   * 아무도 모르는** 상태가 된다. 그때 전화를 받고 할 수 있는 일이 있어야 한다.
   *
   * 누가 대표인가는 묻지 않는다 — 그 상사 DB 에서 제일 먼저 만들어진 관리자가 대표다
   * (상사를 열 때 이 서비스가 직접 만든 계정이고, 그보다 먼저 생긴 계정은 있을 수 없다).
   */
  async resetOwnerPassword(tenantId: number): Promise<{ loginId: string; tempPassword: string }> {
    const tempPassword = makeTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, 12);

    return runForTenant(tenantId, async () => {
      const owner = await this.prisma.employee.findFirst({
        where: { role: Role.ADMIN, loginId: { not: null } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, loginId: true },
      });
      if (!owner?.loginId) {
        throw new BadRequestException('이 상사에는 아이디로 로그인하는 관리자 계정이 없습니다.');
      }
      await this.prisma.employee.update({ where: { id: owner.id }, data: { passwordHash } });
      this.logger.warn(`${tenantId}번 상사 대표(${owner.loginId}) 비밀번호를 재발급했습니다.`);
      return { loginId: owner.loginId, tempPassword };
    });
  }
}

/**
 * 상사 번호로 DB 이름을 깎는다.
 *
 * 1번(애니원)만은 이 규칙이 아니다 — 이 시스템이 원래 쓰던 DB 라 이름이 다르고,
 * 그래서 Tenant.dbName 을 칸으로 들고 있다. 여기서 깎는 건 **새로 여는 상사**뿐이다.
 *
 * `biz_t` 접두사는 MySQL 권한과 맞춰 둔 것이다. 서버의 carvior_biz 계정에는
 * `biz_t%` 에만 CREATE 권한을 줬다 — 이름이 어긋나면 DB 생성부터 막힌다.
 */
export function dbNameForTenant(tenantId: number): string {
  return `biz_t${String(tenantId).padStart(4, '0')}`;
}

