import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, CalendarClock, CheckCircle2, ChevronRight, FileText, List, Map as MapIcon, Plus, RefreshCw, Search, UserPlus, Users, Clock } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { SOCKET_EVENT, onSocketEvent } from '../../lib/socket';
import InspectionOrderModal from './InspectionOrderModal';
import InspectionDetail from './InspectionDetail';
import InspectionMap, { type MapPin } from './InspectionMap';
import DriverRecord from './DriverRecord';
import type { AllOf, Claim, Excluded, Inspection, Review } from './types';
import {
  markSeen,
  readSeen,
  shortDateTime,
  statusTone,
  todayKey,
  won,
} from './types';

/**
 * 검차 관리 — 카비어 평가사에게 맡긴 차들.
 *
 * 왜 카비어 관리자 화면을 틀에 띄우지 않았나.
 * 한 번 그렇게 만들어 봤는데, 그건 카비어 운영자가 보는 화면이라 상사 직원에게는
 * 읽을 수 없는 자리가 절반이었다 — "실시간 지도 배정", "취소 로그" 같은 것들은
 * 평가사를 굴리는 사람의 말이지 차를 맡기는 사람의 말이 아니다. 제목이 두 번 뜨고
 * 새로고침 버튼이 두 개 생기는 건 덤이었다.
 *
 * 그래서 자료만 저쪽에서 받아 오고(GET /carvior/inspections) 화면은 여기서 그린다.
 * 상사가 검차에서 하는 일은 네 가지뿐이다 — 맡기고, 어떻게 되는지 보고, 리포트 받고,
 * 얼마 나왔는지 본다. 그 네 가지만 크게 둔다.
 *
 * 맡기는 건 관리자만 — 누르면 진단비가 상사 청구액에 올라간다.
 * 보는 건 전 직원 — 리포트는 다 같이 봐야 쓸모가 있다.
 */

/** 지금 어느 발주사 코드로 카비어를 보고 있는지 — 서버가 알려 준다. */
interface Who {
  enabled: boolean;
  partner: string | null;
  shopName: string | null;
  source: 'tenant' | 'env' | 'none';
}

type FilterKey = 'all' | 'today' | 'waiting' | 'open' | 'done' | 'cancelled';

type ViewKey = 'list' | 'map' | 'record';

const VIEWS: { key: ViewKey; label: string; icon: React.ReactNode }[] = [
  { key: 'list', label: '목록', icon: <List size={13} /> },
  { key: 'map', label: '지도', icon: <MapIcon size={13} /> },
  { key: 'record', label: '평가사', icon: <Users size={13} /> },
];

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'open', label: '진행 중' },
  { key: 'waiting', label: '배정 대기' },
  { key: 'done', label: '완료' },
  { key: 'cancelled', label: '취소' },
];

function matches(key: FilterKey, r: Inspection, today: string): boolean {
  if (key === 'all') return true;
  if (key === 'today') return (r.preferredDateTime ?? '').slice(0, 10) === today && r.status !== 'CANCELLED';
  if (key === 'waiting') return r.status === 'PENDING';
  if (key === 'open') return r.status !== 'COMPLETED' && r.status !== 'CANCELLED';
  if (key === 'done') return r.status === 'COMPLETED';
  return r.status === 'CANCELLED';
}

export default function InspectionModule({ role }: { role: 'EMPLOYEE' | 'ADMIN' }) {
  const isAdmin = role === 'ADMIN';
  const [rows, setRows] = useState<Inspection[]>([]);
  const [loading, setLoading] = useState(true);
  /** 연동 자체가 막힌 경우(상사에 발주사 계정이 없음 등) — 저쪽이 보낸 이유를 그대로 보여준다 */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Inspection | null>(null);
  const [seen, setSeen] = useState<Set<number>>(() => readSeen());
  const [view, setView] = useState<ViewKey>('list');
  /*
    평가사 기록에 쓰는 것들.

    목록과 따로 받아 온다 — 검차 목록만 보러 온 사람에게 후기 세 번 더 물을 일이 없다.
    실패해도 빈 배열로 둔다: 후기 API 가 막혀도 성사율은 목록만으로 센다.
  */
  const [claims, setClaims] = useState<Claim[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [excluded, setExcluded] = useState<Excluded[]>([]);
  /*
    전 상사 보기 — 카비어 운영자만.

    왜 상사 계정으로 가르지 않았나. 카비어 운영자가 쓰는 상사는 1번인데 1번은
    애니원모터스다. 상사로 가르면 애니원이 남의 상사를 같이 본다 — 사람 줄의
    표시로 가른다(Employee.platformOperator). 서버가 같은 것을 다시 본다.
  */
  const [canSeeAll, setCanSeeAll] = useState(false);
  const [allMode, setAllMode] = useState(false);
  /** 열쇠를 아직 안 받은 상사 등 — 왜 안 보이는지 적어 둔다 */
  const [missed, setMissed] = useState<{ code: string; name: string; reason: string }[]>([]);

  useEffect(() => {
    api<{ all: boolean }>('/carvior/scope').then(r => setCanSeeAll(r.all === true), () => setCanSeeAll(false));
  }, []);
  /*
    어느 발주사 코드로 보고 있는가.

    상사 줄에 카비어 열쇠가 없으면 .env 열쇠로 떨어지는데, 그때 보이는 것은 **.env
    주인(애니원)의 검차 목록**이다. 화면에 아무 표시가 없으면 자기 상사 자료인 줄 알고
    본다 — 그래서 늘 적어 둔다.
  */
  const [who, setWho] = useState<Who | null>(null);
  useEffect(() => {
    api<Who>('/carvior/status').then(setWho, () => setWho(null));
  }, []);

  const today = todayKey();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (allMode) {
        const all = await api<AllOf<Inspection>>('/carvior/all/inspections?limit=200');
        setRows(Array.isArray(all?.rows) ? all.rows : []);
        setMissed(all?.failed ?? []);
        setBlocked(null);
        return;
      }
      const data = await api<Inspection[]>('/carvior/inspections?limit=200');
      setRows(Array.isArray(data) ? data : []);
      setMissed([]);
      setBlocked(null);
    } catch (e) {
      setRows([]);
      setBlocked(e instanceof ApiError ? e.message : '검차 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [allMode]);

  const loadRecord = useCallback(async () => {
    const at = allMode ? '/carvior/all' : '/carvior';
    const pick = <T,>(got: unknown): T[] =>
      Array.isArray(got) ? (got as T[]) : Array.isArray((got as AllOf<T>)?.rows) ? (got as AllOf<T>).rows : [];
    const [c, v, e] = await Promise.all([
      api<unknown>(`${at}/claims`).catch(() => []),
      api<unknown>(`${at}/reviews`).catch(() => []),
      api<unknown>(`${at}/excluded-drivers`).catch(() => []),
    ]);
    setClaims(pick<Claim>(c));
    setReviews(pick<Review>(v));
    setExcluded(pick<Excluded>(e));
  }, [allMode]);

  useEffect(() => { void load(); void loadRecord(); }, [load, loadRecord]);

  /*
    카비어에 우리 상사 앞으로 새 건이 들어오면 바로 목록에 올린다.

    전에는 새로고침해야 보였다 — 접수하고 "들어왔나" 보려고 F5 를 누르는 화면이었다.
    알림(토스트)은 RealtimeToasts 가 따로 띄운다. 여기서는 목록만 다시 받는다.

    평가사 기록(loadRecord)까지 다시 받지는 않는다. 갓 접수된 건은 아직 배정도
    안 됐으므로 집계가 바뀔 일이 없다 — 접수가 몰릴 때 쓸데없이 두 번 부른다.
  */
  useEffect(() => onSocketEvent(SOCKET_EVENT.inspectionNew, () => void load()), [load]);
  // 평가사가 시간을 조율하거나 담당이 바뀐 것도 같은 목록에 반영한다.
  useEffect(() => onSocketEvent(SOCKET_EVENT.inspectionChanged, () => void load()), [load]);

  /*
    목록을 다시 받아 오면 서랍이 보던 건도 새 값으로 바꿔 준다.
    안 하면 평가사를 배정하고도 서랍에는 "아직 배정 전"이 그대로 남아서,
    사람은 배정이 안 된 줄 알고 한 번 더 누른다.
  */
  useEffect(() => {
    setPicked(prev => (prev ? rows.find(r => r.id === prev.id) ?? prev : prev));
  }, [rows]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(r => {
      if (!matches(filter, r, today)) return false;
      if (!q) return true;
      return [r.carNumber, r.carModel, r.assignedDriverName, r.dealerName, r.address]
        .some(v => (v ?? '').toLowerCase().includes(q));
    });
  }, [rows, filter, query, today]);

  /*
    머리에 거는 네 숫자. 사장님이 아침에 보고 싶은 것 순서다 —
    오늘 누가 오나 → 아직 사람이 안 붙은 게 있나 → 새로 올라온 리포트가 있나 → 이번 달 얼마.
  */
  const sum = useMemo(() => {
    const month = today.slice(0, 7);
    const thisMonth = rows.filter(r => (r.createdAt ?? '').slice(0, 7) === month && r.status !== 'CANCELLED');
    return {
      today: rows.filter(r => matches('today', r, today)).length,
      waiting: rows.filter(r => r.status === 'PENDING').length,
      fresh: rows.filter(r => r.reportUrl && !seen.has(r.id)).length,
      monthCount: thisMonth.length,
      monthWon: thisMonth.reduce((a, r) => a + (r.billingAmount ?? 0), 0),
    };
  }, [rows, seen, today]);

  const openReport = (r: Inspection) => {
    setSeen(markSeen(r.id));
    if (r.reportUrl) window.open(r.reportUrl, '_blank', 'noopener');
  };

  return (
    // 여백은 화면마다 제각각이면 안 된다 — 홈·공지·차량과 같은 값을 쓴다
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900">검차 관리</h2>
          <p className="text-xs text-slate-500">카비어 평가사가 찾아가서 차 상태를 봐 드립니다.</p>
          {who && (
            <p className="mt-1 text-[11px] text-slate-400">
              {who.partner ? (
                <>
                  발주사 코드 <b className="font-mono text-slate-500">{who.partner}</b> 로 조회 중
                  {who.source === 'env' && (
                    <span className="ml-1 font-semibold text-amber-600">
                      · 이 상사 전용 열쇠가 아직 없어 공용 열쇠로 보고 있습니다
                    </span>
                  )}
                </>
              ) : (
                <span className="font-semibold text-amber-600">카비어 연동이 아직 열리지 않았습니다.</span>
              )}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { void load(); void loadRecord(); }}
            disabled={loading}
            className="flex items-center gap-1 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300 disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> 새로고침
          </button>
          {isAdmin && (
            <button
              onClick={() => setOrderOpen(true)}
              className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-500"
            >
              <Plus size={16} /> 차 맡기기
            </button>
          )}
        </div>
      </div>

      {allMode && missed.length > 0 && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-[11px] leading-relaxed text-amber-800">
          <b>{missed.map(m => m.name).join(', ')}</b> 는 못 받아 왔습니다 — {missed[0].reason}
          <br />검차 열쇠를 아직 안 받은 상사일 수 있습니다. 그 상사 자료만 빠져 있고 나머지는 그대로입니다.
        </p>
      )}

      {blocked && (
        <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-4 py-3 text-xs font-medium text-amber-800">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          {blocked}
        </p>
      )}

      {/* 누르면 아래 목록이 그걸로 걸러진다 — 숫자만 보여 주고 끝내면 "그래서 어느 건데"가 남는다 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          active={filter === 'today'}
          onClick={() => setFilter(filter === 'today' ? 'all' : 'today')}
          icon={<CalendarClock size={16} />}
          tone="indigo"
          label="오늘 방문"
          value={sum.today}
          hint="오늘 평가사가 갑니다"
        />
        <Tile
          active={filter === 'waiting'}
          onClick={() => setFilter(filter === 'waiting' ? 'all' : 'waiting')}
          icon={<Clock size={16} />}
          tone={sum.waiting > 0 ? 'amber' : 'slate'}
          label="배정 대기"
          value={sum.waiting}
          hint={sum.waiting > 0 ? '아직 갈 사람을 찾는 중입니다' : '모두 배정됐습니다'}
        />
        <Tile
          active={false}
          onClick={() => setFilter('done')}
          icon={<FileText size={16} />}
          tone={sum.fresh > 0 ? 'emerald' : 'slate'}
          label="새 리포트"
          value={sum.fresh}
          hint={sum.fresh > 0 ? '아직 안 열어 보신 리포트' : '새로 올라온 건 없습니다'}
        />
        <Tile
          active={false}
          onClick={() => setFilter('all')}
          icon={<CheckCircle2 size={16} />}
          tone="slate"
          label="이번 달"
          value={sum.monthCount}
          hint={sum.monthWon > 0 ? `청구 ${won(sum.monthWon)}` : '청구 금액 집계 전'}
        />
      </div>

      {!isAdmin && (
        <p className="rounded-xl bg-slate-50 px-4 py-2.5 text-[11px] text-slate-500">
          차를 맡기는 건 관리자만 할 수 있습니다 — 누르면 진단비가 청구에 올라갑니다.
          필요하시면 관리자에게 말씀해 주세요. 진행 상태와 리포트는 모두 보실 수 있습니다.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className={`flex flex-wrap gap-1 ${view === 'record' ? 'invisible' : ''}`}>
          {FILTERS.map(f => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-lg px-3 py-1.5 text-xs transition-colors ${
                filter === f.key
                  ? 'bg-indigo-600 font-bold text-white'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {/* 목록 ↔ 지도 ↔ 평가사. 어디에 몰려 있는지도, 누가 어땠는지도 표로는 안 보인다. */}
        {/*
          전 상사 보기 — 카비어 운영자에게만 뜬다.

          켜면 남의 상사 건이 섞여 들어오므로 손을 쓰는 길은 전부 닫힌다(서랍이 읽기
          전용이 된다). 안 닫으면 배정이 **내 상사 열쇠로** 나간다.
        */}
        {canSeeAll && (
          <button
            onClick={() => { setAllMode(v => !v); setPicked(null); }}
            className={`ml-auto flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-bold transition-colors ${
              allMode ? 'bg-indigo-600 text-white' : 'bg-white text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300'
            }`}
          >
            <Building2 size={13} /> {allMode ? '전 상사 보는 중' : '전 상사 보기'}
          </button>
        )}
        <div className={`flex items-center gap-1 rounded-xl bg-white p-0.5 ring-1 ring-slate-200 ${canSeeAll ? '' : 'ml-auto'}`}>
          {VIEWS.map(v => (
            <button
              key={v.key}
              onClick={() => setView(v.key)}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                view === v.key ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {v.icon} {v.label}
            </button>
          ))}
        </div>
        <div className={`relative ${view === 'record' ? 'hidden' : ''}`}>
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="차량번호 · 차명 · 평가사 · 주소"
            className="w-60 rounded-xl bg-white py-2 pl-8 pr-3 text-xs outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
          />
        </div>
      </div>

      {view === 'record' ? (
        <DriverRecord
          rows={rows}
          claims={claims}
          reviews={reviews}
          excluded={excluded}
          isAdmin={isAdmin && !allMode}
          onChanged={() => void loadRecord()}
        />
      ) : view === 'map' ? (
        <InspectionMap
          height={460}
          pins={shown
            .filter(r => r.lat != null && r.lng != null)
            .map<MapPin>(r => ({
              id: String(r.id),
              lat: r.lat as number,
              lng: r.lng as number,
              label: r.carNumber,
              sub: r.assignedDriverName ?? r.statusLabel,
              kind: 'car',
              // 핀을 누르면 그 건 서랍이 열린다 — 지도에서 보고 바로 손을 쓸 수 있어야 한다
              onClick: () => setPicked(r),
            }))}
        />
      ) : (
        <InspectionTable
          rows={shown}
          total={rows.length}
          loading={loading}
          seen={seen}
          isAdmin={isAdmin && !allMode}
          showShop={allMode}
          onPick={setPicked}
          onOpenReport={openReport}
        />
      )}

      {picked && (
        <InspectionDetail
          row={picked}
          role={role}
          // 내 상사 건인지로 가른다 — 전 상사 보기에도 내 상사 건은 섞여 있다
          readOnly={allMode && picked.shopCode !== who?.partner}
          onClose={() => setPicked(null)}
          onOpenReport={openReport}
          onChanged={() => void load()}
        />
      )}

      {orderOpen && (
        <InspectionOrderModal onClose={() => setOrderOpen(false)} onOrdered={() => void load()} />
      )}
    </div>
  );
}

const TONES: Record<string, string> = {
  indigo: 'bg-indigo-50 text-indigo-600',
  amber: 'bg-amber-50 text-amber-600',
  emerald: 'bg-emerald-50 text-emerald-600',
  slate: 'bg-slate-100 text-slate-500',
};

/** 머리에 거는 숫자 한 칸. 숫자만 크게 두고, 그 밑에 그게 무슨 뜻인지 한 줄 적는다. */
function Tile({
  icon, tone, label, value, hint, active, onClick,
}: {
  icon: React.ReactNode;
  tone: keyof typeof TONES | string;
  label: string;
  value: number;
  hint: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-2xl bg-white px-4 py-3.5 text-left ring-1 transition-all hover:ring-indigo-300 ${
        active ? 'ring-2 ring-indigo-500' : 'ring-slate-200'
      }`}
    >
      <div className="mb-1.5 flex items-center gap-2">
        <span className={`flex h-7 w-7 items-center justify-center rounded-lg ${TONES[tone] ?? TONES.slate}`}>
          {icon}
        </span>
        <span className="text-xs font-semibold text-slate-500">{label}</span>
      </div>
      <p className="text-2xl font-bold leading-none tracking-tight text-slate-900">{value}</p>
      <p className="mt-1.5 truncate text-[11px] text-slate-400">{hint}</p>
    </button>
  );
}

/**
 * 목록.
 *
 * 행 아무 데나 누르면 서랍이 열린다 — "자세히" 같은 작은 글자를 정확히 맞춰 누르게
 * 하면 손이 두 번 간다. 리포트만 따로 눌러 바로 열 수 있게 그 칸은 누르기를 가로챈다.
 */
function InspectionTable({
  rows, total, loading, seen, isAdmin, showShop, onPick, onOpenReport,
}: {
  rows: Inspection[];
  total: number;
  loading: boolean;
  seen: Set<number>;
  isAdmin: boolean;
  /** 전 상사 보기에서만 — 어느 상사 건인지 칸을 하나 더 둔다 */
  showShop: boolean;
  onPick: (r: Inspection) => void;
  onOpenReport: (r: Inspection) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="bg-slate-50/80 text-[11px] font-semibold text-slate-500">
          <tr>
            {showShop && <th className="px-4 py-2.5">상사</th>}
            <th className="px-4 py-2.5">차량</th>
            <th className="px-4 py-2.5">방문 예정</th>
            <th className="px-4 py-2.5">장소</th>
            <th className="px-4 py-2.5">상태</th>
            <th className="px-4 py-2.5">평가사</th>
            <th className="px-4 py-2.5">리포트</th>
            <th className="px-4 py-2.5 text-right">할 일</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr><td colSpan={showShop ? 8 : 7} className="px-4 py-12 text-center text-slate-400">불러오는 중…</td></tr>
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={showShop ? 8 : 7} className="px-4 py-12 text-center">
                <p className="text-sm font-semibold text-slate-500">
                  {total === 0 ? '아직 맡기신 차가 없습니다.' : '조건에 맞는 건이 없습니다.'}
                </p>
                {total === 0 && (
                  <p className="mt-1 text-xs text-slate-400">
                    위 <b>차 맡기기</b>를 누르시면 평가사가 찾아갑니다.
                  </p>
                )}
              </td>
            </tr>
          ) : (
            rows.map(r => (
              <tr
                key={r.id}
                onClick={() => onPick(r)}
                className="cursor-pointer border-t border-slate-100 hover:bg-indigo-50/40"
              >
                {showShop && (
                  <td className="px-4 py-3 text-[11px] font-semibold text-indigo-600">{r.shopName ?? '-'}</td>
                )}
                <td className="px-4 py-3">
                  <span className="block font-mono font-bold text-slate-800">{r.carNumber}</span>
                  <span className="block text-[11px] text-slate-400">{r.carModel || '-'}</span>
                </td>
                <td className="px-4 py-3 text-slate-600">{shortDateTime(r.preferredDateTime)}</td>
                <td className="max-w-[220px] truncate px-4 py-3 text-slate-500">{r.address || '-'}</td>
                <td className="px-4 py-3">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${statusTone(r.status)}`}>
                    {r.statusLabel}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-600">
                  {r.assignedDriverName || <span className="text-amber-600">배정 대기</span>}
                </td>
                <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                  {r.reportUrl ? (
                    <button
                      onClick={() => onOpenReport(r)}
                      className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline"
                    >
                      <FileText size={12} /> 보기
                      {!seen.has(r.id) && <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-rose-500" />}
                    </button>
                  ) : (
                    <span className="text-slate-300">-</span>
                  )}
                </td>
                {/*
                  할 일.

                  배정·등록증·성능기록부를 서랍 안에만 두었더니, 행을 눌러 보지 않은
                  사람에게는 아무것도 바뀌지 않은 화면이었다. 가장 자주 하는 것 하나를
                  표에 꺼내 두고, 나머지는 "자세히"로 연다.
                */}
                <td className="px-4 py-3 text-right whitespace-nowrap">
                  {isAdmin && !r.assignedDriverName && r.status !== 'CANCELLED' && r.status !== 'COMPLETED' ? (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white">
                      <UserPlus size={11} /> 배정
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-slate-400">
                      자세히 <ChevronRight size={12} />
                    </span>
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
