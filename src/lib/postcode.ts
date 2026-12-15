/**
 * 주소 검색(다음 우편번호) — 열쇠가 필요 없다.
 *
 * 왜 두나 — 평가사가 찾아갈 주소를 손으로 치게 두면 오타·줄임말이 그대로 들어간다.
 * 그 주소로 저쪽이 담당 평가사를 찾기 때문에, 한 글자가 틀리면 "이 지역을 담당하는
 * 평가사가 없습니다" 가 뜨고 사람은 왜인지 모른다.
 *
 * 카카오 지도 SDK 와 달리 이건 **JS 키가 없어도 된다.** 그래서 지도는 못 띄워도
 * 주소 검색은 늘 쓸 수 있다.
 */

const SCRIPT_ID = 'daum-postcode';
const SRC = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';

interface PostcodeResult {
  roadAddress: string;
  jibunAddress: string;
  /** 건물명 — "래미안아파트" 같은 것. 상세주소 첫 글자로 넣어 주면 손이 덜 간다 */
  buildingName?: string;
  userSelectedType?: 'R' | 'J';
}

declare global {
  interface Window {
    daum?: { Postcode: new (opts: { oncomplete: (d: PostcodeResult) => void }) => { open: () => void } };
  }
}

let loading: Promise<void> | null = null;

function load(): Promise<void> {
  if (window.daum?.Postcode) return Promise.resolve();
  // 여러 곳에서 동시에 열어도 스크립트는 한 번만 — 두 번 붙이면 onload 가 엇갈린다
  if (loading) return loading;

  loading = new Promise<void>((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
    const el = existing ?? document.createElement('script');
    if (!existing) {
      el.id = SCRIPT_ID;
      el.src = SRC;
      el.async = true;
      document.head.appendChild(el);
    }
    el.addEventListener('load', () => resolve(), { once: true });
    el.addEventListener('error', () => {
      // 다음에 다시 시도할 수 있게 비워 둔다 — 한 번 실패했다고 영영 못 쓰게 두지 않는다
      loading = null;
      reject(new Error('주소 검색을 불러오지 못했습니다.'));
    }, { once: true });
  });
  return loading;
}

/**
 * 주소 검색 창을 연다. 고르면 도로명 주소와 건물명을 돌려준다.
 *
 * 못 열면 throw 한다 — 부르는 쪽에서 "직접 입력하세요" 로 떨어뜨리게.
 */
export async function openPostcode(): Promise<{ address: string; buildingName: string }> {
  await load();
  const Postcode = window.daum?.Postcode;
  if (!Postcode) throw new Error('주소 검색을 불러오지 못했습니다.');

  return new Promise(resolve => {
    new Postcode({
      oncomplete: d => {
        // 고른 쪽(도로명/지번)을 그대로 따른다. 도로명이 없는 주소도 있어서 폴백을 둔다.
        const address = (d.userSelectedType === 'J' ? d.jibunAddress : d.roadAddress) || d.roadAddress || d.jibunAddress;
        resolve({ address, buildingName: d.buildingName ?? '' });
      },
    }).open();
  });
}
