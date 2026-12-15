import { useEffect, useState } from 'react';
import { X, Search } from 'lucide-react';
import { api } from '../lib/api';

interface UnionFree {
  used: number;
  limit: number;
  remaining: number;
}

/** 하루 동안 다시 안 띄우려고 눌린 시각을 적어 둔다. */
const DISMISS_KEY = 'carvior-biz:inspection-promo-dismissed-at';

/** 검차 신청은 카비어 본사이트에서 받는다 — 비즈에는 접수 화면이 없다. */
// 조합은 전부 딜러다 — 구매동행(/inspection)이 아니라 딜러 전용 출장검차로 보낸다.
// 그쪽이라야 리포트가 차주가 아니라 딜러에게 온다.
const INSPECTION_URL = 'https://carvior.store/dealer-inspection';

/*
  조합임원 검차 선착순 안내.

  카비어 메인이 아니라 여기 띄운다 — 상사에서 일하시는 분들이 검차를 부르는
  당사자라서다. 메인은 들어오자마자 창이 뜨는 걸 안 하기로 해서 공지사항으로 뺐다.

  남은 자리는 서버가 센다(carvior 의 공개 API 를 비즈 서버가 중계한다). 못 받으면
  숫자 없이 안내만 보여준다 — 화면에 숫자를 적어 두면 다 찬 뒤에도 "남았다"고
  말하게 되고, 그건 거짓말이 된다.
*/
export default function InspectionPromo() {
  const [visible, setVisible] = useState(false);
  const [free, setFree] = useState<UnionFree | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem(DISMISS_KEY);
    if (stored && (Date.now() - Number(stored)) / 86_400_000 < 1) return;
    setVisible(true);
  }, []);

  useEffect(() => {
    if (!visible) return;
    api<UnionFree | null>('/carvior/union-free')
      .then(d => setFree(d ?? null))
      .catch(() => setFree(null));
  }, [visible]);

  const dismissForDay = () => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setVisible(false);
  };

  if (!visible) return null;

  // 선착순이 끝났으면 "무료"를 내세우지 않는다. 끝난 혜택을 크게 걸어두면
  // 눌러 들어갔다가 돈을 내야 하는 걸 알게 된다 — 그게 제일 나쁘다.
  const freeOpen = !free || free.remaining > 0;

  return (
    <div className="fixed bottom-4 left-1/2 z-40 w-[min(20rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:left-auto sm:right-5 sm:bottom-5 sm:translate-x-0">
      <div className="flex items-center gap-3 bg-gradient-to-r from-violet-600 to-indigo-600 px-4 py-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/20">
          <Search className="h-4 w-4 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-tight text-white">매입 전, 카비어 출장검차</p>
          <p className="mt-0.5 text-[11px] text-violet-200">평가사가 차 있는 곳으로 갑니다</p>
        </div>
        <button
          onClick={() => setVisible(false)}
          className="shrink-0 rounded-lg p-1 text-white/70 transition-colors hover:bg-white/20 hover:text-white"
          aria-label="닫기"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {freeOpen ? (
        <div className="border-b-2 border-amber-200 bg-amber-50 px-4 py-3 text-center">
          <p className="text-[13px] font-bold leading-tight text-amber-900">
            🎉 조합임원 선착순 <span className="text-amber-600">{free ? `${free.limit}분` : '5분'}</span> — 검차 <span className="text-amber-600">무료</span>
          </p>
          <p className="mt-1 text-[11px] text-amber-700">
            {free ? `${free.remaining}자리 남았어요` : '신청하실 때 조합임원이라고 체크해 주세요'}
          </p>
        </div>
      ) : (
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-center">
          <p className="text-[11px] font-bold text-slate-500">선착순 무료는 마감되었습니다</p>
        </div>
      )}

      <div className="px-4 py-4">
        <div className="mb-3 rounded-xl border-2 border-violet-200 bg-violet-50/60 px-3 py-3 text-center">
          <span className="mb-1 inline-block rounded-full bg-violet-600 px-2 py-0.5 text-[10px] font-bold text-white">
            조합임원 특가
          </span>
          <p className="text-2xl font-bold leading-none text-slate-900">
            99,000<span className="text-xs font-bold">원</span>
          </p>
          <p className="mt-1 text-[10px] font-bold text-violet-600">차급 무관 · 수입차도 동일</p>
        </div>

        <p className="mb-3 text-center text-[11px] leading-relaxed text-slate-400">
          일반 요금은 차급에 따라 달라집니다.<br />신청 화면에서 바로 확인하실 수 있어요.
        </p>

        <a
          href={INSPECTION_URL}
          target="_blank"
          rel="noreferrer"
          onClick={() => setVisible(false)}
          className="block w-full rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 py-3 text-center text-sm font-bold text-white transition-colors hover:from-violet-500 hover:to-indigo-500"
        >
          검차 신청하기 →
        </a>
      </div>

      <button
        onClick={dismissForDay}
        className="w-full border-t border-slate-100 py-2.5 text-xs font-bold text-slate-400 transition-colors hover:text-slate-600"
      >
        오늘 하루 보지 않기
      </button>
    </div>
  );
}
