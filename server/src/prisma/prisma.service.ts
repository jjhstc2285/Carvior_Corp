import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { TenantClientRegistry } from '../tenants/tenant-client.registry';

/**
 * 서비스 37곳이 주입받는 이름.
 *
 * ⚠ 이 클래스는 **실제로 만들어지지 않는다.** 이름표(DI 토큰)와 타입 노릇만 한다.
 *   진짜 실체는 아래 createRoutingPrisma() 가 만드는 대리자이고, prisma.module.ts 의
 *   useFactory 가 이 이름에 그걸 물려 준다.
 *
 *   PrismaClient 를 상속해 두는 이유는 타입 때문이다 — 이걸 떼면 37개 파일의
 *   `this.prisma.notice.findMany()` 가 전부 타입 오류가 난다.
 */
export class PrismaService extends PrismaClient {}

const logger = new Logger('prisma');

/**
 * 건드리면 안 되는 이름들.
 *
 * Nest 는 provider 를 받아들일 때 onModuleInit 같은 게 있는지 **읽어 본다.** 그 읽기가
 * 대리자를 타면 요청 밖에서 상사를 찾게 되고, 그러면 서버가 뜨다가 죽는다.
 * 그래서 이 이름들은 상사를 묻지 않고 undefined 로 답한다(연결 수명은 등록소가 챙긴다).
 *
 * then/catch/finally 도 같이 막는다 — 이게 있으면 await 할 때 Promise 로 오해받는다.
 */
const NOT_ROUTED = new Set([
  'onModuleInit',
  'onModuleDestroy',
  'onApplicationBootstrap',
  'onApplicationShutdown',
  'beforeApplicationShutdown',
  'then',
  'catch',
  'finally',
  'constructor',
]);

/**
 * 쿼리를 가로채 그 요청의 상사 DB 로 넘기는 대리자.
 *
 * 왜 이렇게까지 하나 — 서비스 37개 파일이 `this.prisma.xxx.findMany()` 를 그대로 쓰고
 * 있어서, 상사를 인자로 돌리려면 쿼리 133곳을 전부 고쳐야 한다. 한 군데만 빠뜨려도
 * 남의 상사 자료가 보이는 구멍이고 tsc 는 안 잡아준다. 여기서 한 번 가로채면 그 파일들은
 * **한 줄도 안 고쳐도 된다.**
 *
 * 상사가 안 정해진 채로 쿼리를 하면 여기서 던진다. 조용히 1번으로 치지 않는다 —
 * 그게 가장 나쁜 실패이기 때문이다(상사를 못 알아낸 요청이 전부 애니원 자료를 읽는다).
 */
export function createRoutingPrisma(registry: TenantClientRegistry): PrismaService {
  return new Proxy({} as PrismaService, {
    get(_target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (NOT_ROUTED.has(prop)) return undefined;

      const client = registry.current();
      const value = Reflect.get(client, prop) as unknown;
      // 메서드는 원래 주인에게 묶어서 넘긴다 — 안 묶으면 $transaction 안에서 this 가 깨진다.
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(client) : value;
    },
    // 있는지 물어보는 것만으로 상사를 찾게 두지 않는다.
    has(_target, prop) {
      return typeof prop === 'string' && !NOT_ROUTED.has(prop);
    },
  });
}

/** 등록소가 준비됐는지 한 줄 남긴다 — 라우팅이 켜졌다는 걸 로그에서 봐야 한다. */
export function logRoutingReady(): void {
  logger.log('상사별 DB 라우팅 켜짐 — 요청마다 그 상사 DB 를 본다');
}
