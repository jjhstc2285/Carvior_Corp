import { api, setToken } from './api';
import type { Role } from '../types';

export type AuthProvider = 'KAKAO' | 'NAVER' | 'LOCAL';

export interface AuthUser {
  id: string; // 직원 id
  name: string;
  position: string;
  role: Role;
  provider: AuthProvider | null;
  /**
   * 소속 상사와 켜져 있는 모듈. 제품을 처음 쓴 상사가 1번이다.
   *
   * 카비어가 이 프로그램을 여러 상사에게 주면서 생겼다 — 상사마다 쓰는 모듈이 달라서,
   * 메뉴를 코드가 아니라 이 목록으로 가른다.
   *
   * 옛 세션(이 기능 전에 로그인해 둔 사람)에는 없다. 없으면 전부 보여준다 —
   * 메뉴가 갑자기 비어 버리면 고장으로 받아들인다.
   */
  tenant?: {
    id: number;
    code: string;
    name: string;
    modules: string[];
    /**
     * 상사 제 간판. 안 올렸으면 null — 그때는 카비어 마크와 기본 대문 사진을 쓴다.
     * 옛 세션에는 이 칸 자체가 없다(선택인 이유).
     */
    logoUrl?: string | null;
    coverUrl?: string | null;
  } | null;

  /**
   * 카비어 운영자인가 — 상사 개설 신청함을 보여 줄지 가른다.
   *
   * 전에는 "1번 상사의 관리자"로 갈랐는데 1번은 애니원모터스다. 둘이 같은 줄이라,
   * 카비어에 전체보기를 주면 애니원이 남의 상사 자료를 같이 보게 된다 —
   * 사람 줄의 표시로 바꿨다. 옛 세션에는 없으므로 선택이다(없으면 아니다).
   */
  platformOperator?: boolean;
}

interface LoginResponse {
  accessToken: string;
  user: AuthUser & { linked: true };
}

export interface PendingResponse {
  linked: false;
  pendingToken: string;
}

/**
 * carvior 소속을 보고 가입 신청까지 대신 올려 둔 경우.
 *
 * 연결할 직원이 아직 없으니 연결 단계를 태우지 않는다 — 화면은 "대표님 승인을
 * 기다려 주세요"만 보여주면 된다.
 */
export interface AppliedResponse {
  linked: false;
  applied: true;
  shopName: string;
}

/** 관리자 계정 로그인 (아이디 + 비밀번호) */
export async function loginWithPassword(loginId: string, password: string): Promise<AuthUser> {
  const res = await api<LoginResponse>('/auth/login', {
    method: 'POST',
    body: { loginId, password },
    skipAuthRedirect: true,
  });
  setToken(res.accessToken);
  return res.user;
}

/**
 * 소셜 로그인.
 *
 * TODO: 카카오/네이버 개발자센터에서 앱 등록 후 실제 SDK로 교체.
 *   카카오 — Kakao.Auth.login() → Kakao.API.request('/v2/user/me')
 *   네이버 — naver_id_login → /v1/nid/me
 * 지금은 SDK가 준 프로필을 서버로 넘기는 뒷부분만 구현돼 있다.
 */
export async function loginWithSocial(
  provider: 'KAKAO' | 'NAVER',
  profile: { providerId: string; name?: string },
): Promise<AuthUser | PendingResponse | AppliedResponse> {
  const res = await api<LoginResponse | PendingResponse | AppliedResponse>('/auth/social', {
    method: 'POST',
    body: { provider, providerId: profile.providerId, name: profile.name },
    skipAuthRedirect: true,
  });

  if ('linked' in res && res.linked === false) return res;

  const ok = res as LoginResponse;
  setToken(ok.accessToken);
  return ok.user;
}

/**
 * carvior.store 에서 넘어온 표로 로그인한다.
 *
 * 저쪽에 이미 로그인해 계신 분이 마이페이지 메뉴의 "카비어 비즈"를 누르면,
 * 90초짜리 표가 주소 뒤(#)에 실려 넘어온다. 그걸 떼어 여기로 보낸다.
 */
export async function loginWithCarvior(token: string): Promise<AuthUser | AppliedResponse> {
  const res = await api<LoginResponse | AppliedResponse>('/auth/carvior', {
    method: 'POST',
    body: { token },
    skipAuthRedirect: true,
  });

  if ('applied' in res) return res;

  const ok = res as LoginResponse;
  setToken(ok.accessToken);
  return ok.user;
}

/** 소셜 계정을 사내 직원과 연결 */
export async function linkSocialToEmployee(pendingToken: string, employeeId: string): Promise<AuthUser> {
  const res = await api<LoginResponse>('/auth/link', {
    method: 'POST',
    body: { pendingToken, employeeId },
    skipAuthRedirect: true,
  });
  setToken(res.accessToken);
  return res.user;
}

/** 저장된 토큰으로 현재 로그인 상태 복구 */
export async function fetchMe(): Promise<AuthUser> {
  return api<AuthUser>('/auth/me');
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await api<void>('/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
}

export function logoutLocal(): void {
  setToken(null);
}
