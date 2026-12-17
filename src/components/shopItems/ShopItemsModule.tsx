import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Car, Check, Pencil, RefreshCw, Search, ShieldCheck, UserPlus, Users, X,
} from 'lucide-react';
import { api } from '../../lib/api';

/**
 * 상사매물 — 우리 상사 사람이 carvior.store 에 올린 차와 거기서 신청한 검차.
 *
 * 왜 검차 관리와 따로 두나.
 * 검차 관리는 **이 화면에서 맡긴 것**만 뜬다(발주사 코드로 긁어 온다). 직원이 자기
 * 폰으로 carvior.store 앱에 올린 매물이나 거기서 직접 넣은 신청은 상사 쪽에서
 * 아예 안 보였다 — 대표님이 "우리 직원이 올린 차가 왜 여기 없냐"고 물으시는 자리가
 * 바로 이것이다. 여기는 **사람 기준**으로 모은다: 소속이 승인된 분들 것 전부.
 *
 * 한 줄 표인 까닭은 상사에서 쓰던 표가 그 모양이기 때문이다. 차량번호로 찾고
 * 눈으로 훑는 것이 이 일의 전부라, 카드로 깔면 한 화면에 열 대도 못 본다.
 */

interface ShopRow {
  kind: 'item' | 'booking';
  id: number;
  carNumber: string | null;
  title: string | null;
  memo: string | null;
  accident: boolean;
  hasReport: boolean;
  inspectedAt: string | null;
  year: string | null;
  mileage: number | null;
  fuel: string | null;
  transmission: string | null;
  color: string | null;
  price: number | null;
  photo: string | null;
  ownerName: string | null;
  ownerPhone: string | null;
  status: string | null;
  saleStage: string | null;
  selfRegistered: boolean;
  at: string | null;
  visitAt?: string | null;
  driver?: string | null;
  source?: string | null;
  requestType?: string | null;
}

interface ShopItems {
  ok: boolean;
  /** 카비어 운영자인가 — 사업자등록번호를 적을 수 있는 사람 */
  canEdit: boolean;
  reason?: string;
  bizNumber: string;
  members: { id: number; name: string }[];
  rows: ShopRow[];
}

interface Applicant {
  id: number;
  name: string | null;
  phone: string | null;
  companyName: string | null;
}

type KindFilter = 'all' | 'item' | 'booking';

/** 왜 비었는지 — 빈 표만 띄우면 고장인지 자료가 없는 건지 알 수가 없다. */
const REASONS: Record<string, { title: string; detail: string }> = {
  'no-biz-number': {
    title: '아직 사업자등록번호가 등록돼 있지 않습니다.',
    detail:
      '상사매물은 사업자등록번호로 우리 상사 사람을 가립니다. 카비어 담당자에게 상사 사업자등록번호 등록을 요청해 주세요.',
  },
  'no-biz-number-operator': {
    title: '이 상사에 사업자등록번호가 아직 없습니다.',
    detail: '아래에 적으면 바로 켜집니다 — 이 번호로 "우리 상사 사람"을 가립니다.',
  },
  'no-lookup-key': {
    title: '카비어 연동이 열려 있지 않습니다.',
    detail: '카비어 담당자에게 상사매물 연동을 요청해 주세요.',
  },
  'no-tenant': {
    title: '상사를 확인하지 못했습니다.',
    detail: '로그아웃했다가 다시 들어와 주세요.',
  },
  refused: {
    title: '카비어가 조회를 거절했습니다.',
    detail: '잠시 뒤 다시 눌러 보시고, 계속 같으면 카비어 담당자에게 알려 주세요.',
  },
  unreachable: {
    title: '카비어에 닿지 못했습니다.',
    detail: '서버가 잠시 멈춰 있을 수 있습니다. 1~2분 뒤 다시 눌러 주세요.',
  },
};

function manWon(v: number | null): string {
  if (v == null) return '-';
  // store_items 는 만원 단위로 적고 bookings 는 원 단위로 적는다. 10만 넘으면 원이다.
  const man = v >= 100000 ? Math.round(v / 10000) : v;
  return `${man.toLocaleString()}만`;
}

function shortDate(v: string | null | undefined): string {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export default function ShopItemsModule() {
  const [data, setData] = useState<ShopItems | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>('all');
  const [owner, setOwner] = useState('all');
  const [q, setQ] = useState('');
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [reviewing, setReviewing] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api<ShopItems>('/carvior/shop-items?limit=500'));
    } catch (e) {
      setError(e instanceof Error ? e.message : '불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  /*
    소속 신청은 따로 읽는다 — 매물이 못 떠도(번호 미등록 등) 신청은 보여야 한다.
    여기서 승인하면 바로 아래 표에 그분 차가 늘어난다. 한 화면에서 원인과 결과가
    보여야 "승인했는데 왜 안 뜨지"가 안 생긴다.
  */
  const loadApplicants = useCallback(async () => {
    try {
      setApplicants(await api<Applicant[]>('/carvior/shop-applicants'));
    } catch {
      setApplicants([]);
    }
  }, []);

  const review = async (id: number, name: string, action: 'approve' | 'reject') => {
    setReviewing(id);
    try {
      await api(`/carvior/shop-applicants/${id}`, { method: 'PATCH', body: { action } });
      await Promise.all([loadApplicants(), load()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : `${name} 처리에 실패했습니다.`);
    } finally {
      setReviewing(null);
    }
  };

  useEffect(() => {
    void load();
    void loadApplicants();
  }, [load, loadApplicants]);

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const key = q.trim().toLowerCase();
    return all.filter(r => {
      if (kind !== 'all' && r.kind !== kind) return false;
      if (owner !== 'all' && (r.ownerName ?? '') !== owner) return false;
      if (!key) return true;
      // 차량번호·차명·담당자·메모 — 상사에서 찾을 때 쓰는 네 가지
      return [r.carNumber, r.title, r.ownerName, r.memo]
        .some(v => (v ?? '').toLowerCase().includes(key));
    });
  }, [data, kind, owner, q]);

  const counts = useMemo(() => {
    const all = data?.rows ?? [];
    return {
      all: all.length,
      item: all.filter(r => r.kind === 'item').length,
      booking: all.filter(r => r.kind === 'booking').length,
    };
  }, [data]);

  const owners = useMemo(() => {
    const names = new Set<string>();
    for (const r of data?.rows ?? []) if (r.ownerName) names.add(r.ownerName);
    return [...names].sort((a, b) => a.localeCompare(b, 'ko'));
  }, [data]);

  /*
    왜 비었는지 — 번호가 없을 때는 운영자용 문구로 갈아 끼운다. 운영자에게
    "담당자에게 요청하세요"는 자기한테 요청하라는 말이 된다.
  */
  const reasonKey =
    data?.reason === 'no-biz-number' && data.canEdit ? 'no-biz-number-operator' : (data?.reason ?? '');
  const notice = !loading && data && !data.ok ? REASONS[reasonKey] : undefined;

  return (
    // 여백은 화면마다 제각각이면 안 된다 — 검차 관리와 같은 값을 쓴다
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900">상사매물</h2>
          <p className="text-xs text-slate-500">
            소속이 승인된 우리 상사 분들이 카비어에 올린 차와 신청한 검차입니다.
            {data?.members.length ? ` · 직원 ${data.members.length}명` : ''}
          </p>
          {data?.canEdit && data.ok && data.bizNumber && (
            <div className="mt-1.5">
              <BizNumberEditor current={data.bizNumber} onSaved={() => void load()} />
            </div>
          )}
        </div>
        <button
          onClick={() => { void load(); void loadApplicants(); }}
          disabled={loading}
          className="flex items-center gap-1 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300 disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> 새로고침
        </button>
      </div>

      {error && (
        <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          {error}
        </p>
      )}

      {notice && (
        <div className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-4 py-3 text-xs font-medium text-amber-800">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notice.title}</p>
            <p className="mt-0.5 text-amber-700">{notice.detail}</p>
            {data?.canEdit && data.reason === 'no-biz-number' && (
              <div className="mt-2">
                <BizNumberEditor current="" onSaved={() => void load()} />
              </div>
            )}
          </div>
        </div>
      )}

      {/*
        소속 신청 — 승인해야 그분 차가 아래 표에 들어온다.

        전에는 이 승인을 카비어 대시보드에서만 할 수 있었다. 상사에서 "우리 직원"을
        보는 자리는 비즈인데 승인만 다른 제품으로 가라고 하면, 대표님이 직원 하나
        받을 때마다 두 제품을 오가야 한다 — 게다가 그쪽은 카비어 운영자 화면이다.
      */}
      {applicants.length > 0 && (
        <div className="rounded-2xl bg-white p-4 ring-1 ring-indigo-200">
          <p className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
            <UserPlus size={15} className="text-indigo-500" />
            소속 신청 {applicants.length}건
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            승인하시면 그분이 카비어에 올린 차와 신청한 검차가 아래 목록에 들어옵니다.
          </p>
          <div className="mt-3 space-y-2">
            {applicants.map(a => (
              <div
                key={a.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5"
              >
                <span className="text-sm font-semibold text-slate-800">{a.name ?? '이름 없음'}</span>
                {a.phone && <span className="text-xs text-slate-500">{a.phone}</span>}
                {a.companyName && (
                  <span className="rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-500 ring-1 ring-slate-200">
                    {a.companyName}
                  </span>
                )}
                <div className="ml-auto flex gap-1.5">
                  <button
                    onClick={() => void review(a.id, a.name ?? '', 'approve')}
                    disabled={reviewing === a.id}
                    className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Check size={12} /> 승인
                  </button>
                  <button
                    onClick={() => void review(a.id, a.name ?? '', 'reject')}
                    disabled={reviewing === a.id}
                    className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-rose-300 disabled:opacity-50"
                  >
                    <X size={12} /> 거절
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {([
          ['all', '전체', counts.all],
          ['item', '매물', counts.item],
          ['booking', '검차 신청', counts.booking],
        ] as [KindFilter, string, number][]).map(([k, label, n]) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              kind === k
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300'
            }`}
          >
            {label} {n}
          </button>
        ))}

        {owners.length > 1 && (
          <select
            value={owner}
            onChange={e => setOwner(e.target.value)}
            className="rounded-xl bg-white px-3 py-2.5 text-xs text-slate-600 outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
          >
            <option value="all">담당자 전체</option>
            {owners.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        )}

        <div className="relative ml-auto">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="차량번호 · 차명 · 담당자"
            className="w-60 rounded-xl bg-white py-2 pl-8 pr-3 text-xs outline-none ring-1 ring-slate-200 focus:ring-indigo-400 placeholder:text-slate-400"
          />
        </div>
      </div>

      {/*
        카드로 깐다 — 표가 아니라.

        처음엔 상사에서 쓰시던 한 줄 표를 그대로 옮겼는데, 칸이 열넷이라 가로로 한참
        밀렸고 사진이 엄지손톱만 했다. 이 목록에서 사람이 하는 일은 값을 대조하는 게
        아니라 "어떤 차가 우리 상사에 있나"를 훑는 것이다 — 그러면 사진이 커야 한다.
        carvior.store 마이페이지·차 구경하기와 같은 모양이라 오가도 눈이 안 바뀐다.
      */}
      {loading ? (
        <p className="rounded-2xl bg-white px-4 py-16 text-center text-sm text-slate-400 ring-1 ring-slate-200">
          불러오는 중…
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-2xl bg-white px-4 py-16 text-center text-sm text-slate-400 ring-1 ring-slate-200">
          {data?.rows.length ? '찾는 차가 없습니다.' : '아직 올라온 차가 없습니다.'}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {rows.map(r => <ShopCard key={`${r.kind}-${r.id}`} row={r} />)}
        </div>
      )}

      {!loading && rows.length > 0 && (
        <p className="text-right text-[11px] text-slate-400">{rows.length}건</p>
      )}
    </div>
  );
}

/**
 * 사업자등록번호 적는 칸 — 카비어 운영자에게만 보인다.
 *
 * 전에는 컨트롤 DB 에 UPDATE 를 치는 것이 유일한 길이었다. 상사를 열 때마다 사람이
 * SQL 을 쳐야 하는 자리는 언젠가 반드시 빠뜨리고, 빠뜨리면 화면이 통째로 비어서
 * "고장났다"로 돌아온다.
 */
function BizNumberEditor({ current, onSaved }: { current: string; onSaved: () => void }) {
  const [open, setOpen] = useState(!current);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const digits = value.replace(/[^0-9]/g, '');

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      await api('/carvior/shop-biz-number', { method: 'PATCH', body: { bizNumber: digits } });
      setOpen(false);
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <div className="flex items-center gap-2 text-[11px] text-slate-500">
        <span>
          사업자등록번호 <strong className="font-semibold text-slate-700">{current}</strong>
        </span>
        <button
          onClick={() => { setValue(current); setOpen(true); }}
          className="flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 font-semibold text-slate-500 hover:bg-slate-50"
        >
          <Pencil size={10} />
          바꾸기
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && digits.length === 10) void save(); }}
          placeholder="123-45-67890"
          inputMode="numeric"
          className="w-40 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 placeholder:text-slate-400"
        />
        <button
          onClick={() => void save()}
          disabled={saving || (digits.length !== 10 && digits.length !== 0)}
          className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
        >
          <Check size={12} />
          {digits.length === 0 && current ? '지우기' : '등록'}
        </button>
        {current && (
          <button
            onClick={() => { setOpen(false); setErr(null); }}
            className="rounded-lg px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-100"
          >
            취소
          </button>
        )}
        {/* 10자리를 안 채웠을 때 버튼이 왜 안 눌리는지 적어 준다 */}
        {digits.length > 0 && digits.length !== 10 && (
          <span className="text-[11px] text-slate-400">숫자 10자리 ({digits.length}/10)</span>
        )}
      </div>
      {err && <p className="text-[11px] font-semibold text-rose-600">{err}</p>}
    </div>
  );
}

/** 매물·검차가 같은 모양으로 깔린다 — 상사에서 보기엔 둘 다 "우리 차"다. */
function ShopCard({ row: r }: { row: ShopRow }) {
  const spec = [r.year, r.mileage != null ? `${r.mileage.toLocaleString()}km` : null, r.fuel, r.transmission]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200">
      <div className="relative aspect-[4/3] bg-slate-100">
        {r.photo ? (
          <img src={r.photo} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-slate-300">
            <Car size={36} />
          </div>
        )}
        <span
          className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[10px] font-bold ${
            r.kind === 'item' ? 'bg-indigo-600 text-white' : 'bg-emerald-600 text-white'
          }`}
        >
          {r.kind === 'item' ? '매물' : '검차'}
        </span>
        {/* 진단이 붙은 차는 한눈에 — 상사에서 값을 매길 때 가장 먼저 보는 것이다 */}
        {r.hasReport && (
          <span className="absolute right-2 top-2 flex items-center gap-0.5 rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
            <ShieldCheck size={10} /> 진단
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-3">
        <p className="truncate text-sm font-bold text-slate-900">{r.title ?? '차명 미정'}</p>
        <p className="text-[11px] text-slate-400">
          {r.carNumber ?? <span className="text-slate-300">번호 미정</span>}
          {spec && ` · ${spec}`}
        </p>

        {/* 검차는 언제 누가 가는지가 값보다 중요하다 */}
        {r.kind === 'booking' && (r.visitAt || r.driver) && (
          <p className="text-[11px] text-slate-500">
            {r.visitAt ? `방문 ${String(r.visitAt).slice(0, 16).replace('T', ' ')}` : ''}
            {r.driver ? ` · ${r.driver}` : ''}
          </p>
        )}
        {r.kind === 'item' && r.memo && (
          <p className="line-clamp-1 text-[11px] text-slate-400">{r.memo}</p>
        )}

        <p className="mt-0.5 text-base font-black leading-none text-indigo-600">
          {r.price == null ? <span className="text-sm text-slate-300">가격 미정</span> : manWon(r.price)}
        </p>

        <div className="mt-auto flex items-center gap-1 pt-2 text-[11px] text-slate-400">
          <Users size={11} className="shrink-0" />
          <span className="truncate">{r.ownerName ?? '-'}</span>
          {!r.accident && r.kind === 'item' && (
            <span className="ml-auto shrink-0 font-semibold text-slate-500">무사고</span>
          )}
          <span className={r.kind === 'item' && !r.accident ? 'shrink-0' : 'ml-auto shrink-0'}>
            {shortDate(r.at)}
          </span>
        </div>
      </div>
    </div>
  );
}
