/**
 * 카카오 로그인 — SDK 를 필요할 때만 불러온다.
 *
 * 왜 env 로 켜고 끄나 — 자바스크립트 키는 도메인 등록까지 끝나야 동작한다. 키가 없는
 * 동안 버튼을 살려 두면 눌렀을 때 카카오 쪽에서 오류가 나는데, 그걸 본 상사 대표님은
 * "카비어가 고장났다"로 받아들이신다. 키가 들어오면 그날 바로 켜진다 — 코드는 안 고친다.
 *
 * 열쇠는 숨길 값이 아니다(브라우저에서 쓰라고 주는 공개 키다). 숨겨야 하는 건
 * REST API 키와 Admin 키 쪽이고, 그건 여기 없다.
 */

const JS_KEY = ((import.meta.env.VITE_KAKAO_JS_KEY as string | undefined) ?? '').trim();

export const kakaoEnabled = JS_KEY !== '';

interface KakaoSdk {
  isInitialized(): boolean;
  init(key: string): void;
  Auth: { login(opts: { success: () => void; fail: (e: unknown) => void }): void };
  API: { request(opts: { url: string }): Promise<KakaoProfile> };
}

interface KakaoProfile {
  id: number | string;
  kakao_account?: { profile?: { nickname?: string } };
  properties?: { nickname?: string };
}

declare global {
  interface Window {
    Kakao?: KakaoSdk;
  }
}

const SDK_URL = 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.2/kakao.min.js';

let loading: Promise<KakaoSdk> | null = null;

/** SDK 를 한 번만 불러온다 — 두 번 부르면 init 에서 터진다. */
function loadSdk(): Promise<KakaoSdk> {
  if (window.Kakao?.isInitialized?.()) return Promise.resolve(window.Kakao);
  if (loading) return loading;

  loading = new Promise<KakaoSdk>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SDK_URL;
    el.async = true;
    el.onload = () => {
      const sdk = window.Kakao;
      if (!sdk) {
        reject(new Error('카카오 로그인을 불러오지 못했습니다.'));
        return;
      }
      if (!sdk.isInitialized()) sdk.init(JS_KEY);
      resolve(sdk);
    };
    el.onerror = () => {
      // 다음에 다시 시도할 수 있게 비워 둔다 — 안 비우면 영영 실패한 약속을 돌려준다.
      loading = null;
      reject(new Error('카카오 로그인을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    };
    document.head.appendChild(el);
  });

  return loading;
}

/**
 * 카카오로 로그인하고 계정번호와 이름을 받아 온다.
 *
 * 받아 오는 건 둘뿐이다 — 서버가 이 계정번호로 carvior.store 에 물어보고, 거기 적혀 있는
 * 이름·연락처·소속을 쓴다. 여기서 더 받아 봐야 저쪽 값이 더 정확하다.
 */
export async function loginWithKakaoProfile(): Promise<{ providerId: string; name?: string }> {
  if (!kakaoEnabled) throw new Error('카카오 로그인이 아직 준비되지 않았습니다.');

  const sdk = await loadSdk();
  await new Promise<void>((resolve, reject) => {
    sdk.Auth.login({
      success: () => resolve(),
      fail: () => reject(new Error('카카오 로그인이 취소되었습니다.')),
    });
  });

  const me = await sdk.API.request({ url: '/v2/user/me' });
  const name = me.kakao_account?.profile?.nickname ?? me.properties?.nickname;
  return { providerId: String(me.id), name };
}
