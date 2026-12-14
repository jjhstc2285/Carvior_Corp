import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { ANYONE_TENANT_ID, requireTenantId } from './tenant-context';

/**
 * 상사마다 DB 연결을 하나씩 들고 있는 곳.
 *
 * 왜 DB 를 가르나 — 대안은 56개 모델에 tenantId 를 붙이고 쿼리 133곳마다 필터를 다는
 * 것이었다. 한 군데만 빠뜨려도 그게 바로 남의 상사 자료가 보이는 구멍인데, tsc 는 그걸
 * 안 잡아준다. 연결 자체를 가르면 빠뜨릴 자리가 없다.
 *
 * ⚠ 상사 목록을 메모리에 들고 있다. pm2 가 fork 단일 프로세스라(ecosystem.config.js
 *   instances: 1) 안전하다. 혹시 cluster 로 늘리는 날에는 이 캐시가 프로세스마다 따로
 *   놀아서, 새 상사를 연 프로세스만 그 상사를 알게 된다 — 그때는 refresh 를 신호로
 *   돌리거나 캐시를 레디스로 옮겨야 한다.
 */
@Injectable()
export class TenantClientRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TenantClientRegistry.name);

  private readonly clients = new Map<number, PrismaClient>();
  /** 상사 번호 → DB 이름. 뜰 때 한 번 읽어 두고, 상사를 열 때 갱신한다. */
  private readonly dbNames = new Map<number, string>();
  /** 지금 열려 있는(active) 상사 번호. "아직 상사가 하나뿐인가"를 DB 안 보고 답하려고 둔다. */
  private readonly activeIds = new Set<number>();

  private readonly mainUrl: string;
  private readonly mainDbName: string;

  constructor(
    config: ConfigService,
    private readonly control: ControlPrismaService,
  ) {
    this.mainUrl = config.getOrThrow<string>('DATABASE_URL');
    this.mainDbName = dbNameOf(this.mainUrl);
  }

  async onModuleInit(): Promise<void> {
    await this.refresh();
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.clients.values()].map((c) => c.$disconnect().catch(() => undefined)));
  }

  /** 상사 명단을 다시 읽는다. 뜰 때 한 번, 그리고 상사를 새로 열 때. */
  async refresh(): Promise<void> {
    const rows = await this.control.tenant.findMany({
      select: { id: true, dbName: true, code: true, active: true },
    });
    this.activeIds.clear();
    for (const t of rows) {
      if (t.active) this.activeIds.add(t.id);
      // dbName 이 비어 있는 상사는 담지 않는다. 담아 두면 엉뚱한 DB 이름으로 연결을
      // 만들려다 알 수 없는 오류가 나는데, 빠져 있으면 "상사를 모른다"로 깔끔히 막힌다.
      if (t.dbName) this.dbNames.set(t.id, t.dbName);
      else this.logger.warn(`${t.code}(${t.id}) 의 dbName 이 비어 있어 연결을 만들 수 없습니다.`);
    }
    this.logger.log(`상사 ${this.dbNames.size}곳 (열려 있음 ${this.activeIds.size}곳)`);
  }

  /**
   * 아직 상사가 하나뿐인가.
   *
   * 이게 왜 있나 — 옛 토큰(tid 가 없던 시절에 발급된 것)과 웹소켓을 1번으로 되돌려 주는
   * 분기가 있는데, 상사가 둘이 되는 순간 그 되돌이는 **남의 자료를 읽히는 구멍**이 된다.
   * 날짜를 정해 손으로 지우려 했더니 "지우는 걸 잊는다"가 유일한 실패 조건이 됐다.
   * 그래서 조건으로 바꿨다 — 둘째 상사가 열리는 순간 스스로 닫힌다.
   *
   * 메모리만 본다. 요청마다 도는 자리라 DB 를 보면 안 된다.
   */
  singleTenant(): boolean {
    return this.activeIds.size === 1;
  }

  /** 지금 요청의 상사 연결. 상사가 안 정해졌으면 던진다(조용히 1번으로 치지 않는다). */
  current(): PrismaClient {
    return this.clientFor(requireTenantId());
  }

  /**
   * 상사 번호로 연결을 가져온다. 없으면 그 자리에서 만든다.
   *
   * 동기 함수인 이유 — 쿼리를 가로채는 대리자(createRoutingPrisma)가 `this.prisma.xxx`
   * 접근 순간에 연결을 골라야 하는데, 그 자리는 await 를 걸 수 없다. 그래서 DB 이름은
   * 미리 읽어 두고(refresh) 여기서는 만들기만 한다. PrismaClient 생성은 즉시 끝나고
   * 실제 접속은 첫 쿼리에서 일어난다.
   */
  clientFor(tenantId: number): PrismaClient {
    const existing = this.clients.get(tenantId);
    if (existing) return existing;

    /*
      1번(애니원)은 명단을 읽기 전에도 안다 — DATABASE_URL 이 가리키는 DB 가 곧 1번이다.

      이 되돌이가 필요한 이유는 **부팅 순서** 때문이다. 뜰 때 한 번 도는 일(주차장 구조
      넣기)과 주기 작업의 첫 바퀴가 이 등록소의 refresh() 보다 먼저 돌 수 있는데, 그러면
      "1번 상사를 모릅니다" 로 조용히 넘어가 버린다(try/catch 안이라 티도 안 난다).
    */
    const dbName = this.dbNames.get(tenantId) ?? (tenantId === ANYONE_TENANT_ID ? this.mainDbName : undefined);
    if (!dbName) {
      throw new Error(
        `${tenantId}번 상사를 모릅니다. 상사 명단에 없거나 dbName 이 비어 있습니다.`,
      );
    }

    const client = new PrismaClient({ datasources: { db: { url: this.urlFor(dbName) } } });
    this.clients.set(tenantId, client);
    this.logger.log(`${tenantId}번 상사 연결 준비 — ${dbName}`);
    return client;
  }

  /**
   * 새로 연 상사를 명단에 반영한다(승인 버튼이 부른다).
   *
   * active 를 같이 받는 이유 — 상사를 여는 중에는 Tenant 줄이 먼저 생기고 DB 는 나중에
   * 만들어진다. 그 사이에 열린 것으로 세어 버리면 singleTenant() 가 먼저 꺼져서,
   * 아직 아무 문제 없는 1번 상사 사람들이 미리 로그아웃된다.
   */
  register(tenantId: number, dbName: string, active: boolean): void {
    this.dbNames.set(tenantId, dbName);
    if (active) this.activeIds.add(tenantId);
    else this.activeIds.delete(tenantId);
  }

  /**
   * 아직 상사를 모르는 자리(로그인·가입 신청)에서 쓴다.
   *
   * 상사가 **딱 하나뿐이면** 그것으로 친다. 지금이 그 상태라서, 이 규칙은 "상사가 하나일
   * 때만 맞고 둘이 되는 순간 스스로 멈추는" 안전한 기본값이다. 둘 이상이면 null 을 주고,
   * 부르는 쪽이 "아이디를 찾을 수 없다"로 거절한다 — 아무 상사나 골라 주는 것보다 낫다.
   */
  async soleTenantId(): Promise<number | null> {
    const actives = await this.control.tenant.findMany({
      where: { active: true },
      select: { id: true },
      take: 2,
    });
    return actives.length === 1 ? actives[0].id : null;
  }

  /**
   * 상사 DB 주소를 만든다.
   *
   * ⚠ new URL() 로 만들었다가 다시 문자열로 뽑지 않는다. 비밀번호에 기호가 섞여 있으면
   *   다시 뽑을 때 인코딩이 바뀌어 접속이 조용히 깨진다. 그래서 DB 이름 자리만 갈아끼운다.
   */
  urlFor(dbName: string): string {
    // 1번(원래 쓰던 DB)은 주소를 손대지 않는다 — 돌고 있는 연결의 설정을 바꿀 이유가 없다.
    if (dbName === this.mainDbName) return this.mainUrl;

    const q = this.mainUrl.indexOf('?');
    const head = q >= 0 ? this.mainUrl.slice(0, q) : this.mainUrl;
    const tail = q >= 0 ? this.mainUrl.slice(q) : '';
    const slash = head.lastIndexOf('/');
    const swapped = head.slice(0, slash + 1) + dbName;

    /*
      상사마다 커넥션 풀을 좁게 잡는다.

      Prisma 는 기본으로 CPU 수에 비례해 연결을 연다. 상사가 열 곳만 돼도 MySQL 기본
      한도(151)를 넘보게 되고, 넘는 순간 터지는 건 새 상사가 아니라 **전부**다.
    */
    if (tail.includes('connection_limit')) return swapped + tail;
    return swapped + (tail ? `${tail}&connection_limit=3` : '?connection_limit=3');
  }
}

/** `mysql://user:pw@host:3306/이름?...` → `이름` */
function dbNameOf(url: string): string {
  const q = url.indexOf('?');
  const head = q >= 0 ? url.slice(0, q) : url;
  return head.slice(head.lastIndexOf('/') + 1);
}
