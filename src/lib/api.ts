/**
 * API 클라이언트.
 *
 * 같은 도메인에서 Apache가 /api를 NestJS로 넘겨주므로 기본 베이스는 '/api'다.
 * 개발 중 Vite dev 서버에서 쓸 때만 VITE_API_BASE로 서버 주소를 지정한다.
 */
const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api';

const TOKEN_KEY = 'carvior-biz-token';
/** 애니원모터스 이름으로 저장돼 있던 옛 키. 한 번만 옮겨 담고 지운다 — 안 하면 전원 로그아웃된다. */
const LEGACY_TOKEN_KEY = 'anyone-motors-token';

let token: string | null = null;
try {
  token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    const legacy = localStorage.getItem(LEGACY_TOKEN_KEY);
    if (legacy) {
      token = legacy;
      localStorage.setItem(TOKEN_KEY, legacy);
      localStorage.removeItem(LEGACY_TOKEN_KEY);
    }
  }
} catch {
  // 시크릿 모드 등에서 접근이 막힐 수 있음 — 토큰 없이 시작
}

export function getToken(): string | null {
  return token;
}

export function setToken(value: string | null): void {
  token = value;
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // 저장이 안 되면 이번 세션에서만 유지된다
  }
}

/** 토큰이 만료·무효일 때 앱 전체가 로그인 화면으로 돌아가게 알린다. */
export const UNAUTHORIZED_EVENT = 'carvior-biz:unauthorized';

export class ApiError extends Error {
  readonly status: number;
  /**
   * 서버가 붙여준 원인 코드. 화면이 문구를 뒤져서 원인을 알아내지 않아도 되게 쓴다
   * (예: 출근 거부가 'PC 미등록'인지 '사무실 밖'인지).
   */
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** FormData를 보낼 때 사용(Content-Type을 브라우저가 직접 정하게 둔다) */
  formData?: FormData;
  /** 401이어도 로그인 화면으로 튕기지 않음(로그인 요청 자체) */
  skipAuthRedirect?: boolean;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.formData ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });
  } catch {
    throw new ApiError(0, '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.');
  }

  if (res.status === 401 && !options.skipAuthRedirect) {
    setToken(null);
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    throw new ApiError(401, '로그인이 필요합니다.');
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();

  /*
    JSON 이 아닌 답이 올 때가 있다 — 그걸 그대로 JSON.parse 에 넣으면 안 된다.

    서버(pm2)가 안 떠 있으면 앞단 Apache 가 자기 503 **HTML** 을 내준다. 전에는 그게
    JSON.parse 로 들어가서, 로그인 화면에 Unexpected token '<', "<!DOCTYPE "...
    is not valid JSON 이 떴다. 보는 쪽에서는 아이디를 잘못 쳤는지 서버가 죽었는지
    알 수가 없고, 개발자가 봐도 한참 걸린다.

    여기서 상태 코드로 갈라 말해 준다. 502·503·504 는 "서버가 지금 안 떠 있다"는
    뜻이고, 그 밖의 글자 답은 중간에 뭔가가 가로챈 것이다.
  */
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        throw new ApiError(res.status, '서버가 잠시 멈춰 있습니다. 1~2분 뒤 다시 눌러 주세요.');
      }
      throw new ApiError(res.status, `서버에서 알 수 없는 답이 왔습니다. (${res.status})`);
    }
  }

  if (!res.ok) {
    const message = extractMessage(data) ?? `요청에 실패했습니다. (${res.status})`;
    const code = extractCode(data);

    /*
      돈 장부 통행증이 시간 지나 막혔다.

      화면마다 이걸 따로 알아채게 두면 한 군데는 꼭 빠뜨린다 — 그러면 화면은 열려 있는데
      아무것도 안 불러와지는 상태로 남는다. 여기서 한 번 치우고 알린다.
    */

    throw new ApiError(res.status, message, code);
  }

  return data as T;
}

/**
 * NestJS ValidationPipe는 message를 배열로 준다(필드별 오류).
 * 사용자에게는 첫 줄만 보여주면 충분하다.
 */
function extractMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const message = (data as { message?: unknown }).message;
  if (Array.isArray(message)) return message[0] as string;
  if (typeof message === 'string') return message;
  return null;
}

function extractCode(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const code = (data as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}


/**
 * 로그인된 상태로 **파일**을 받아 온다.
 *
 * api() 는 응답을 JSON 으로 읽어서 사진·PDF 에는 못 쓴다. 그렇다고 파일을 공개 주소로
 * 내주면(사업자등록증처럼 대외비인 것) 주소를 받은 누구나 로그인 없이 열 수 있어서,
 * 서버가 권한을 보고 내용을 실어 보내는 자리가 따로 있다. 그 자리를 부르는 쪽이다.
 *
 * 돌려주는 주소는 이 탭에서만 사는 blob: 주소다. 다 보고 나면 부른 쪽에서
 * URL.revokeObjectURL 로 놓아 줘야 메모리에 쌓이지 않는다.
 */
export async function apiBlobUrl(path: string): Promise<string> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { headers });
  } catch {
    throw new ApiError(0, '서버에 연결할 수 없습니다. 네트워크 상태를 확인해 주세요.');
  }

  if (res.status === 401) {
    setToken(null);
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    throw new ApiError(401, '로그인이 필요합니다.');
  }

  if (!res.ok) {
    // 실패 응답은 JSON 이다 — 파일이 아니라 사유가 온다.
    let message = `파일을 받지 못했습니다. (${res.status})`;
    try {
      const data: unknown = JSON.parse(await res.text());
      message = extractMessage(data) ?? message;
    } catch {
      // 사유를 못 읽으면 기본 문구로 둔다
    }
    throw new ApiError(res.status, message);
  }

  return URL.createObjectURL(await res.blob());
}
