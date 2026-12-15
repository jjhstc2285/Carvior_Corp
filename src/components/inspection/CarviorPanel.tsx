import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import InspectionModule from './InspectionModule';

/**
 * 발주사 패널 — 카비어 대시보드를 비즈 안에서 그대로 쓴다.
 *
 * 왜 옮겨 짓지 않았나. 이 화면들(진단 신청목록·실시간 지도 배정·취소 로그…)은
 * 카비어 대시보드에 이미 다 있고, 신청목록 하나만 해도 수천 줄이다. 비즈로 베껴
 * 오면 그날부터 두 벌을 같이 고쳐야 하고, 한쪽만 고치는 날이 반드시 온다.
 * 여기서는 **로그인만 넘겨 주고** 화면은 있는 것을 쓴다.
 *
 * 로그인을 넘기는 방법: 비즈 서버가 카비어에서 90초짜리 표를 받아 오고, 그 표를
 * 주소 뒤(#)에 달아 대시보드의 입장 페이지로 보낸다. # 뒤는 서버로 가지 않아서
 * 중간 기록에 표가 남지 않는다.
 *
 * 두 주소가 같은 사이트(carvior.store)라서 로그인 쿠키가 틀 안에서도 살아 있다.
 * 도메인이 갈라지면 이 방식은 바로 깨진다 — 옮길 때 가장 먼저 확인할 것.
 */

/**
 * 탭 한 줄.
 *
 * path 가 빈 칸('')인 것 하나는 비즈가 직접 그리는 화면이다 — 차를 맡기는 버튼이
 * 거기 있다. 나머지는 카비어 대시보드를 그대로 띄운다(path 는 basePath /admin 제외).
 */
const PAGES: { key: string; label: string; path: string }[] = [
  { key: 'home', label: '모니터링', path: '/' },
  { key: 'new', label: '신규 접수', path: '/diagnosis/new' },
  { key: 'list', label: '진단 신청목록', path: '/diagnosis' },
  { key: 'map', label: '실시간 지도 배정', path: '/diagnosis/map' },
  { key: 'cancel', label: '취소 로그', path: '/diagnosis/cancel-logs' },
  { key: 'local', label: '간편 맡기기', path: '' },
];

type Ticket = { ok: boolean; token?: string; reason?: string; baseUrl: string };

/** 표를 못 받았을 때 — 무엇을 하면 되는지까지 적는다. 비어 있는 화면이 제일 나쁘다. */
function reasonText(reason?: string): string {
  if (reason === 'no-account') return '카비어에 이 상사의 발주사 계정이 아직 없습니다. 카비어 담당자에게 상사 개설을 요청해 주세요.';
  if (reason === 'no-lookup-key') return '서버에 카비어 연동 열쇠가 설정되지 않았습니다(CARVIOR_LOOKUP_KEY).';
  if (reason === 'network') return '카비어에 연결하지 못했습니다. 잠시 후 다시 눌러 주세요.';
  if (reason?.startsWith('carvior-')) return `카비어가 응답하지 않았습니다 (${reason.replace('carvior-', '')}).`;
  return '발주사 패널을 열지 못했습니다.';
}

export default function CarviorPanel({ role }: { role: 'EMPLOYEE' | 'ADMIN' }) {
  const [page, setPage] = useState(PAGES[0]);
  const [src, setSrc] = useState<string | null>(null);
  const [base, setBase] = useState<string>('https://carvior.store');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  /*
    표는 한 번만 쓴다. 처음 들어올 때 입장 페이지를 거쳐 로그인하고, 그 뒤 탭을
    옮길 때는 주소만 바꾼다 — 탭마다 표를 새로 끊으면 90초짜리를 분당 몇 장씩
    발급하게 되고, 그때마다 로그인이 다시 일어나 화면이 깜빡인다.
  */
  const signedIn = useRef(false);

  const open = useCallback(async (target: typeof PAGES[number], force = false) => {
    if (!target.path) { setLoading(false); setError(null); return; }
    setLoading(true);
    setError(null);
    try {
      if (signedIn.current && !force) {
        setSrc(`${base}/admin${target.path}${target.path.includes('?') ? '&' : '?'}embed=1`);
        return;
      }
      const t = await api<Ticket>('/carvior/panel-ticket');
      setBase(t.baseUrl);
      if (!t.ok || !t.token) {
        setError(reasonText(t.reason));
        setSrc(null);
        return;
      }
      signedIn.current = true;
      const next = encodeURIComponent(target.path);
      setSrc(`${t.baseUrl}/admin/panel-entry?next=${next}#ticket=${encodeURIComponent(t.token)}`);
    } catch (e) {
      // 연동이 안 열린 상사는 서버가 503 과 함께 이유를 적어 보낸다.
      setError((e as Error)?.message || '발주사 패널을 열지 못했습니다.');
      setSrc(null);
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => { void open(PAGES[0], true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const goto = (p: typeof PAGES[number]) => {
    setPage(p);
    void open(p);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {PAGES.map(p => (
          <button
            key={p.key}
            type="button"
            onClick={() => goto(p)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
              page.key === p.key
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300'
            }`}
          >
            {p.label}
          </button>
        ))}

        <div className={`ml-auto flex items-center gap-1.5${page.path ? '' : ' hidden'}`}>
          <button
            type="button"
            onClick={() => { signedIn.current = false; void open(page, true); }}
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300"
          >
            <RefreshCw size={12} />새로고침
          </button>
          {/* 틀 안이 좁을 때를 위한 길 — 지도 배정처럼 넓게 봐야 하는 화면이 있다. */}
          <a
            href={src ?? `${base}/admin`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300"
          >
            <ExternalLink size={12} />새 창
          </a>
        </div>
      </div>

      {!page.path ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <InspectionModule role={role} />
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-white ring-1 ring-slate-200">
          {loading && (
            <p className="absolute left-0 right-0 top-0 bg-indigo-50 px-4 py-1.5 text-[11px] font-semibold text-indigo-600">
              불러오는 중…
            </p>
          )}
          {src && (
            <iframe
              key={src}
              src={src}
              title="카비어 발주사 패널"
              className="h-full w-full border-0"
              onLoad={() => setLoading(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}
