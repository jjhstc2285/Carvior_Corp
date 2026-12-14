import { Logger } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { NextFunction, Request, Response } from 'express';
import { ANYONE_TENANT_ID, runForTenant } from './tenant-context';
import type { TenantClientRegistry } from './tenant-client.registry';

const logger = new Logger('tenant');

/**
 * 요청마다 "어느 상사인가"를 깔아 주는 미들웨어.
 *
 * ⚠ Nest 미들웨어(NestMiddleware + forRoutes)가 아니라 **그냥 express 미들웨어**인 이유
 *   두 가지다.
 *
 *   ① 순서 — 토큰을 검사하는 가드(passport)가 하필 직원을 DB 에서 읽는다
 *      (jwt.strategy 의 employee.findUnique). 그 읽기가 이미 상사 DB 를 골라야 하는
 *      일이라, 상사는 가드보다 **먼저** 정해져 있어야 한다.
 *
 *   ② 경로 — 이 프로젝트는 express 5 다. forRoutes('*') 는 express 5 의 경로 파서에서
 *      터진다(별 하나만으로는 이름 없는 와일드카드라 거절당한다). 전 경로에 거는 일에
 *      경로 문법을 끌어들일 이유가 없어서, main.ts 에서 app.use 로 통째로 건다.
 *
 * 여기서 하는 일은 길 안내지 권한 심사가 아니다. 서명이 틀린 토큰은 "모르겠다"로 두고
 * 넘긴다 — 거절은 뒤의 가드가 한다. 여기서 401 을 던지면 로그인·상사개설처럼 토큰이
 * 없는 게 정상인 자리까지 막힌다.
 */
export function createTenantMiddleware(jwt: JwtService, registry: TenantClientRegistry) {
  return function tenantMiddleware(req: Request, _res: Response, next: NextFunction): void {
    runForTenant(tenantOf(jwt, registry, req), () => next());
  };
}

function tenantOf(jwt: JwtService, registry: TenantClientRegistry, req: Request): number | null {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;

  let payload: unknown;
  try {
    payload = jwt.verify(header.slice('Bearer '.length));
  } catch {
    // 만료·위조 토큰. 모르는 채로 넘기고 가드가 거절하게 둔다.
    return null;
  }

  const tid = (payload as { tid?: unknown })?.tid;
  if (typeof tid === 'number' && Number.isInteger(tid) && tid > 0) return tid;

  /*
    tid 가 없는 토큰 = 이 기능이 들어가기 전에 발급된 토큰.

    토큰 수명이 7일이라 배포 일주일이면 사라지지만, 그 일주일 동안 로그아웃시키지 않으려고
    1번으로 쳐 준다.

    ⚠ 단, **상사가 하나뿐일 때만.** 둘 이상인데도 1번으로 쳐 주면 상사를 못 알아낸 요청이
      조용히 남의 자료를 읽게 된다 — 가장 나쁜 실패다. 날짜를 정해 손으로 지우려 했더니
      "지우는 걸 잊는다"가 유일한 실패 조건이 돼서, 조건으로 바꿨다. 둘째 상사가 열리는
      순간 이 되돌이는 스스로 닫히고, 그 토큰을 든 사람은 다시 로그인하면 된다.
  */
  if (!registry.singleTenant()) return null;

  if (!warnedOnce) {
    warnedOnce = true;
    logger.warn('tid 없는 토큰을 1번(애니원)으로 처리했습니다 — 배포 일주일 뒤에는 안 나와야 합니다.');
  }
  return ANYONE_TENANT_ID;
}

/** 같은 경고를 요청마다 찍지 않는다 — 로그가 그걸로 덮인다. */
let warnedOnce = false;
