import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from './current-user.decorator';

/**
 * 차량 정보를 고칠 수 있는 사람.
 *
 * 상사매물에서 판매완료를 찍고, 스마트옥션에 올리고, 평가사를 부르고, 차가 지금
 * 어디 가 있는지 적는 일. 보는 것과는 다르다 — 이건 carvior.store 에 게시된 실제
 * 매물을 건드리거나 진단비를 상사 청구에 올린다.
 *
 * 세 갈래로 연다.
 *   ① 직급이 대표·사무장 — 사람이 바뀌어도 자리를 물려받은 분이 그대로 한다.
 *     이름으로 박아 두면 사람이 바뀔 때 코드를 고쳐야 하는데 아무도 기억하지 못한다.
 *   ② Role.ADMIN — 직급 글자를 아직 안 적은 상사가 있다. 적기 전까지는 관리자가
 *     아무것도 못 하는 일이 없어야 한다.
 *   ③ 대표님이 넘겨 준 직원(vehicleEditor) — 두 분이 자리를 비운 날 아무 일도 못 하면
 *     차를 판금집에 싣고 간 사람이 그걸 적지도 못한다.
 *
 * ⚠ Role.ADMIN 을 권한 대신 쓰지 않는다. ADMIN 은 급여·정산까지 보는 자리라,
 *   차 담당 직원 한 명에게 주려고 ADMIN 을 달면 장부가 통째로 열린다. 그래서
 *   따로 둔 표시다.
 *
 * ⚠ 화면에서 단추를 감추는 것만으로는 막은 게 아니다 — 주소를 알면 그대로 부를 수
 *   있으니 서버가 같은 기준으로 한 번 더 본다.
 */
export const VEHICLE_EDITOR_POSITIONS = ['대표', '사무장'] as const;

export function canEditVehicles(user: AuthUser | undefined): boolean {
  if (!user) return false;
  if (user.vehicleEditor) return true;
  if (user.role === 'ADMIN') return true;
  return VEHICLE_EDITOR_POSITIONS.some((p) => user.position?.includes(p));
}

export function assertVehicleEditor(user: AuthUser | undefined): void {
  if (canEditVehicles(user)) return;
  throw new ForbiddenException(
    '차량 정보를 고칠 권한이 없습니다. 대표님이나 사무장님께 권한을 요청해 주세요.',
  );
}

/**
 * 권한을 넘길 수 있는 사람 — **대표·사무장만.**
 *
 * Role.ADMIN 으로 열지 않는다. 관리자가 넷보다 많은 상사가 있어서 역할로만 보면
 * 의도보다 넓다 — 권한을 넘기는 일 자체가 권한이다.
 *
 * ⚠ 권한을 받은 직원(vehicleEditor)은 **넘길 수는 없다.** 받은 사람이 또 넘길 수
 *   있으면 하루 만에 전 직원이 갖게 되고, 누가 왜 가졌는지 아무도 모르게 된다.
 */
export function assertVehicleEditorGranter(user: AuthUser | undefined): void {
  if (VEHICLE_EDITOR_POSITIONS.some((p) => user?.position?.includes(p))) return;
  throw new ForbiddenException('대표·사무장만 차량 수정 권한을 넘길 수 있습니다.');
}
