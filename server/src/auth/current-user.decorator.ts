import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Role } from '@prisma/client';

export interface AuthUser {
  id: string;
  name: string;
  /** 직급 — 대표 / 본부장 / 사무장 … 화면을 직급으로 가르는 데 쓴다 */
  position: string;
  /** 부서 — 계약팀처럼 팀 단위로 갈리는 일이 있다(계약팀은 남의 정산도 본다) */
  department: string | null;
  role: Role;
  /**
   * 소속 상사. 제품을 처음 쓴 상사가 1번이다.
   *
   * ⚠ 아직 **이 값으로 자료를 거르는 곳이 없다.** Employee에만 상사 구분이 붙었고
   * 나머지 56개 모델에는 없어서, 두 번째 상사를 올리면 출퇴근·정산·상담이 섞여 보인다.
   * 모델별 스코핑이 끝나기 전까지 상사를 늘리지 말 것.
   */
  tenantId: number;

  /**
   * 카비어 운영자인가 — 상사를 열고 닫고, 전 상사를 가로질러 본다.
   *
   * ⚠ role 과 **다른 축**이다. 상사 대표님도 Role.ADMIN 이지만 이 표시는 없다.
   *   역할로 가리면 2번 상사 대표님이 3번 상사를 열 수 있다.
   */
  platformOperator: boolean;

  /**
   * 차량 정보를 고칠 수 있는 직원인가 — 대표님이 넘겨 준 권한.
   *
   * 대표·사무장은 이 값이 false 라도 할 수 있다. canEditVehicles() 가 직급을 먼저
   * 보고, 이 표시는 그 밖의 직원에게 넘길 때만 쓴다.
   */
  vehicleEditor: boolean;
}

/** 컨트롤러에서 @CurrentUser() user: AuthUser 로 로그인한 직원을 받는다. */
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  const request = ctx.switchToHttp().getRequest<{ user: AuthUser }>();
  return request.user;
});
