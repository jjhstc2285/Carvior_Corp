import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * "지금 이 요청은 어느 상사인가"를 들고 다니는 자리.
 *
 * 왜 매개변수로 넘기지 않나 — 서비스 37개가 `this.prisma.xxx.findMany()` 를 그대로 쓰고
 * 있어서, 상사를 인자로 돌리려면 쿼리 133곳을 전부 고쳐야 한다. 한 군데만 빠뜨려도 그게
 * 바로 남의 상사 자료가 보이는 구멍이고, tsc 는 그걸 안 잡아준다.
 *
 * AsyncLocalStorage 는 요청이 시작될 때 값을 깔아 두면 그 요청에서 이어지는 모든 await
 * 안쪽까지 따라간다. 그래서 쿼리를 한 줄도 안 고치고 연결만 가를 수 있다.
 *
 * ⚠ 요청 밖에서 도는 것(30분마다 도는 집계, 뜰 때 한 번 도는 정리)은 이 값이 비어 있다.
 *   그런 자리는 runForTenant(1, ...) 로 애니원이라고 못 박고 돌린다 — 그 작업들은 전부
 *   애니원 단지·거래처에 맞춰 만든 것이라 신규 상사에게는 켜지도 않는다.
 */
interface TenantStore {
  /** null 이면 "아직 누군지 모른다"(로그인 전). 상사 DB 를 쓰려 하면 그때 막힌다. */
  tenantId: number | null;
  /**
   * 이 요청이 카비어 운영자인가.
   *
   * 왜 여기 싣나 — 이 값은 **토큰에 없다.** 사람 줄(Employee.platformOperator)에서
   * 읽어야 하는데, 그 읽기를 하는 가드(jwt.strategy)는 미들웨어보다 뒤에 돈다.
   * 그래서 미들웨어가 자리만 비워 두고(false), 가드가 읽고 나서 채운다.
   *
   * 서비스마다 AuthUser 를 인자로 받게 고치는 길도 있었지만, 같은 일을 하는 길이
   * 하나 더 생길 때 인자 넘기는 걸 잊는다 — 문맥에 실어 두면 안 잊는다.
   */
  platformOperator: boolean;
}

const storage = new AsyncLocalStorage<TenantStore>();

/** 애니원모터스. 원래 이 시스템은 이 상사 전용이었고, 지금도 1번이다. */
export const ANYONE_TENANT_ID = 1;

/**
 * 카비어 운영자가 로그인하는 상사 = 1번과 같은 줄이다.
 *
 * 같은 숫자에 이름을 둘 붙인 이유는, 쓰임이 다르고 **갈라질 수 있기** 때문이다.
 * ANYONE_TENANT_ID 는 "애니원 단지에 맞춰 만든 주기 작업이 도는 곳"이고,
 * 이쪽은 "상사를 열고 닫을 권한이 있는 곳"이다. 상사 개설 신청함·사업자등록증·승인
 * 버튼은 전부 이 상사의 관리자만 볼 수 있어야 한다 — 안 막으면 2번 상사 대표님이
 * 남의 사업자등록증을 열고 3번 상사를 열 수 있다. 그게 Role.ADMIN 의 기본값이다.
 */
export const PLATFORM_TENANT_ID = 1;

/** 이 요청(또는 작업)을 주어진 상사 것으로 치고 fn 을 돌린다. */
export function runForTenant<T>(tenantId: number | null, fn: () => T): T {
  return storage.run({ tenantId, platformOperator: false }, fn);
}

/**
 * 사람 토큰 없이 카비어 운영자로 도는 자리 — carvior-back 이 서버끼리 아는 열쇠로
 * 넘겨 주는 길(internal.controller)이 여기 해당한다. 그쪽은 이미 대시보드 관리자
 * 세션을 확인하고 넘기므로, 사람 줄을 다시 볼 수가 없다(biz 에 가입한 사람이 아니다).
 */
export function runAsPlatformOperator<T>(tenantId: number | null, fn: () => T): T {
  return storage.run({ tenantId, platformOperator: true }, fn);
}

/**
 * 가드가 사람 줄을 읽고 나서 채운다. 켜기만 하고 끄지는 않는다 —
 * 끄는 길을 열어 두면 요청 중간에 누가 내려 버리는 수가 생긴다.
 */
export function markPlatformOperator(): void {
  const store = storage.getStore();
  if (store) store.platformOperator = true;
}

/** 이 요청이 카비어 운영자인가. 문맥이 없으면(요청 밖) 아니다. */
export function isPlatformOperator(): boolean {
  return storage.getStore()?.platformOperator === true;
}

/** 지금 문맥의 상사. 문맥 자체가 없으면(요청 밖) null. */
export function currentTenantId(): number | null {
  return storage.getStore()?.tenantId ?? null;
}

/**
 * 상사가 정해져 있어야만 하는 자리에서 쓴다. 없으면 **조용히 1번으로 치지 않고 던진다.**
 *
 * 기본값을 주고 싶은 유혹이 크지만, 그러면 상사를 못 알아낸 요청이 전부 애니원 자료를
 * 읽거나 쓰게 된다 — 가장 나쁜 실패다. 멈추는 편이 낫다.
 */
export function requireTenantId(): number {
  const id = currentTenantId();
  if (id == null) {
    throw new Error(
      '상사가 정해지지 않은 자리에서 상사 DB를 쓰려고 했습니다. ' +
        '로그인 전 요청이라면 ControlPrismaService 를, 주기 작업이라면 runForTenant() 를 쓰세요.',
    );
  }
  return id;
}

/**
 * 애니원(1번) 것으로 치고 돌린다 — **요청 밖에서 도는 주기 작업 전용.**
 *
 * 30분마다 도는 광고비·상조회비·주차장 알림, 하루마다 도는 상품화 일정·장기재고·사진 정리
 * 같은 것들은 요청이 아니라서 "누가 불렀는가"가 없다. 그대로 두면 상사를 못 정해 멈춘다.
 *
 * 1번으로 못 박아도 되는 이유: 이 작업들은 전부 애니원 단지·거래처·텔레그램방에 맞춰 만든
 * 것이라 신규 상사에게는 **모듈 자체가 켜지지 않는다**(v1 8개에 없다).
 *
 * ⚠ 신규 상사에게도 도는 주기 작업이 생기는 날에는 이걸 쓰면 안 된다. 그때는 상사 목록을
 *   돌면서 상사마다 runForTenant 로 한 번씩 돌려야 한다.
 */
export function runForAnyone<T>(fn: () => T): T {
  return runForTenant(ANYONE_TENANT_ID, fn);
}
