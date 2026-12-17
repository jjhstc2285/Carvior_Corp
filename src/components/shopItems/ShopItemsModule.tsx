import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Car, Check, MapPin, Pencil, RefreshCw, Search, ShieldCheck, UserPlus, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import type { Role } from '../../types';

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
  /** 우리 주차장 어디에 서 있나 — 비즈 주차관리에서 붙여 준 값 */
  parking?: { where: string; status: string };
}

interface ShopItems {
  ok: boolean;
  /** 카비어 운영자인가 — 사업자등록번호를 적을 수 있는 사람 */
  canEdit: boolean;
  reason?: string;
  bizNumber: string;
  /** 이 날짜 뒤의 건만 왔다 */
  since?: string;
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

/**
 * 상태 — 지금 이 차가 어디쯤인가.
 *
 * 전에는 안 띄웠는데, 그래서 취소된 검차가 "우리 상사 차"인 양 목록 맨 위에
 * 앉아 있었다. 사진이 없는 것도 취소라서 진단을 안 간 것인데, 줄만 봐서는
 * 사진이 빠진 걸로 읽힌다. 상태를 적으면 그 줄이 왜 그 모양인지가 같이 읽힌다.
 */
const ITEM_STATUS: Record<string, { label: string; tone: string; past?: true }> = {
  active: { label: '판매중', tone: 'bg-emerald-50 text-emerald-600' },
  pending: { label: '검토중', tone: 'bg-amber-50 text-amber-600' },
  sold: { label: '판매완료', tone: 'bg-slate-100 text-slate-500', past: true },
  closed: { label: '종료', tone: 'bg-slate-100 text-slate-500', past: true },
  hidden: { label: '숨김', tone: 'bg-slate-100 text-slate-400', past: true },
};

const BOOKING_STATUS: Record<string, { label: string; tone: string; past?: true }> = {
  PENDING: { label: '접수', tone: 'bg-sky-50 text-sky-600' },
  ASSIGNED: { label: '배정', tone: 'bg-indigo-50 text-indigo-600' },
  IN_PROGRESS: { label: '진단중', tone: 'bg-indigo-50 text-indigo-600' },
  COMPLETED: { label: '진단완료', tone: 'bg-emerald-50 text-emerald-600' },
  CANCELLED: { label: '취소', tone: 'bg-rose-50 text-rose-500', past: true },
};

function statusOf(r: ShopRow) {
  const map = r.kind === 'item' ? ITEM_STATUS : BOOKING_STATUS;
  return map[r.status ?? ''] ?? null;
}

/** 끝난 건인가 — 판매완료·종료·숨김·취소. 기본으로는 접어 둔다. */
function isPast(r: ShopRow) {
  return statusOf(r)?.past === true;
}

export default function ShopItemsModule({ role }: { role: Role }) {
  /*
    매물을 바꾸는 단추는 대표님·사무장님에게만 보인다.

    보는 것과 바꾸는 것은 다르다 — 판매완료·매물 올리기는 carvior.store 에 게시된
    실제 매물을 건드린다. 서버도 같은 기준으로 다시 본다(화면에서 단추만 숨기는
    것은 막은 게 아니다).
  */
  const canAct = role === 'ADMIN';
  const [data, setData] = useState<ShopItems | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<KindFilter>('all');
  const [owner, setOwner] = useState('all');
  const [q, setQ] = useState('');
  const [showPast, setShowPast] = useState(false);
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [reviewing, setReviewing] = useState<number | null>(null);
  /** 지금 손대고 있는 줄 — "kind-id" */
  const [acting, setActing] = useState<string | null>(null);
  /** 매물로 올리는 중인 검차 건과 적고 있는 값 */
  const [listing, setListing] = useState<{ row: ShopRow; price: string; contact: string; year: string } | null>(null);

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

  /** 판매완료 ↔ 되돌리기. 누른 줄만 잠근다 — 목록 전체가 멈추면 뭘 눌렀는지 모른다. */
  const toggleSold = async (r: ShopRow) => {
    const sold = r.status !== 'sold';
    if (sold && !confirm(`${r.title ?? r.carNumber ?? '이 차'} — 판매완료로 바꿀까요?\n전체매물에서 내려갑니다.`)) return;
    setActing(`${r.kind}-${r.id}`);
    try {
      await api(`/carvior/shop-items/${r.id}/sold`, { method: 'PATCH', body: { sold } });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '바꾸지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  const submitListing = async () => {
    if (!listing) return;
    setActing(`booking-${listing.row.id}`);
    try {
      await api('/carvior/shop-items/from-booking', {
        method: 'POST',
        body: {
          bookingId: listing.row.id,
          priceManWon: Number(listing.price),
          contact: listing.contact,
          year: listing.year ? Number(listing.year) : undefined,
        },
      });
      setListing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '올리지 못했습니다.');
    } finally {
      setActing(null);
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
      // 판 차와 취소된 검차가 섞이면 "지금 우리 상사에 뭐가 있나"가 안 보인다
      if (!showPast && isPast(r)) return false;
      if (kind !== 'all' && r.kind !== kind) return false;
      if (owner !== 'all' && (r.ownerName ?? '') !== owner) return false;
      if (!key) return true;
      // 차량번호·차명·담당자·메모 — 상사에서 찾을 때 쓰는 네 가지
      return [r.carNumber, r.title, r.ownerName, r.memo, r.parking?.where]
        .some(v => (v ?? '').toLowerCase().includes(key));
    });
  }, [data, kind, owner, q, showPast]);

  const counts = useMemo(() => {
    const all = (data?.rows ?? []).filter(r => showPast || !isPast(r));
    return {
      all: all.length,
      item: all.filter(r => r.kind === 'item').length,
      booking: all.filter(r => r.kind === 'booking').length,
      past: (data?.rows ?? []).filter(isPast).length,
    };
  }, [data, showPast]);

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

        {counts.past > 0 && (
          <button
            onClick={() => setShowPast(v => !v)}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
              showPast
                ? 'bg-slate-700 text-white'
                : 'bg-white text-slate-400 ring-1 ring-slate-200 hover:ring-slate-300'
            }`}
          >
            지난 건 {counts.past}
          </button>
        )}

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

        칸을 열넷 늘어놓은 표였다가, 사진을 키우려고 카드로 깔았다가, 상사에서 쓰시던
        모양으로 돌아왔다 — 한 줄에 한 대. 칸은 다섯이면 되고(사진·차량·가격·담당자·
        등록일), 사진은 왼쪽에 외관 한 장만 둔다. 카드는 줄마다 높이가 달라져서 위에서
        아래로 훑는 눈을 자꾸 세웠다.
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
        <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200">
          {/* 머리 줄은 칸이 넉넉할 때만 — 좁으면 값이 제목 밑으로 내려가서 머리가 맞지 않는다 */}
          <div className="hidden items-center gap-3 border-b border-slate-100 bg-slate-50/60 px-3 py-2 text-[11px] font-semibold text-slate-400 lg:flex">
            <span className="w-[92px] shrink-0">사진</span>
            <span className="min-w-0 flex-1">차량</span>
            <span className="w-28 shrink-0">주차위치</span>
            <span className="w-20 shrink-0 text-center">상태</span>
            <span className="w-24 shrink-0 text-right">가격</span>
            <span className="w-24 shrink-0 text-right">담당자</span>
            <span className="w-16 shrink-0 text-right">등록일</span>
            {canAct && <span className="w-24 shrink-0 text-right">작업</span>}
          </div>
          {rows.map(r => (
            <ShopLine
              key={`${r.kind}-${r.id}`}
              row={r}
              canAct={canAct}
              busy={acting === `${r.kind}-${r.id}`}
              onSold={() => void toggleSold(r)}
              onList={() => setListing({ row: r, price: '', contact: r.ownerPhone ?? '', year: r.year ?? '' })}
            />
          ))}
        </div>
      )}


      {/*
        매물 올리기 — 사람이 적을 것은 판매가와 연락처뿐이다.

        차명·주행·색상·사진은 진단에서 그대로 끌어온다. 상사가 다시 치게 하면 두 곳이
        어긋나고, 어느 쪽이 맞는지 알 수 없게 된다. 연식은 진단에 없어서 받아 둔다.
      */}
      {listing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          onClick={() => setListing(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">매물로 올리기</p>
                <p className="truncate text-[11px] text-slate-400">
                  {listing.row.title ?? listing.row.carNumber ?? '검차 건'}
                </p>
              </div>
              <button onClick={() => setListing(null)} className="shrink-0 text-slate-400 hover:text-slate-600">
                <X size={16} />
              </button>
            </div>

            <label className="mb-2 block">
              <span className="text-[11px] font-semibold text-slate-500">판매가 (만원)</span>
              <input
                type="number"
                value={listing.price}
                onChange={e => setListing(v => (v ? { ...v, price: e.target.value } : v))}
                placeholder="3000"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <label className="mb-2 block">
              <span className="text-[11px] font-semibold text-slate-500">연락처</span>
              <input
                value={listing.contact}
                onChange={e => setListing(v => (v ? { ...v, contact: e.target.value } : v))}
                placeholder="010-0000-0000"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <label className="mb-3 block">
              <span className="text-[11px] font-semibold text-slate-500">연식 (선택)</span>
              <input
                type="number"
                value={listing.year}
                onChange={e => setListing(v => (v ? { ...v, year: e.target.value } : v))}
                placeholder="2022"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <p className="mb-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              차명·주행·색상·사진은 진단에서 가져옵니다. 올린 뒤 카비어 검토를 거쳐
              게시되며, 그동안 상사매물에는 <b>검토중</b>으로 보입니다.
            </p>

            <div className="flex gap-2">
              <button
                onClick={() => setListing(null)}
                className="flex-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200"
              >
                그만두기
              </button>
              <button
                onClick={() => void submitListing()}
                disabled={!listing.price || !listing.contact || acting !== null}
                className="flex-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {acting ? '올리는 중…' : '매물로 올리기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!loading && rows.length > 0 && (
        <p className="text-right text-[11px] text-slate-400">
          {rows.length}건{data?.since ? ` · ${data.since.replace(/-/g, '.')} 이후` : ''}
        </p>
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

/**
 * 한 줄에 한 대 — 상사에서 쓰시던 표와 같은 모양.
 *
 * 카드로 깔아 봤더니, 한 줄에 네 대씩 들어가는 대신 줄마다 높이가 들쭉날쭉했다.
 * 상사에서 이 목록으로 하는 일은 "우리 차가 몇 대고 뭐가 있나"를 위에서 아래로
 * 훑는 것이라, 눈이 한 세로줄을 따라가야 빠르다. 사진은 왼쪽에 한 장 — 외관 첫
 * 장만 오고, 없으면 비워 둔다.
 */
function ShopLine({
  row: r,
  canAct,
  busy,
  onSold,
  onList,
}: {
  row: ShopRow;
  canAct: boolean;
  busy: boolean;
  onSold: () => void;
  onList: () => void;
}) {
  const spec = [r.year, r.mileage != null ? `${r.mileage.toLocaleString()}km` : null, r.fuel, r.transmission]
    .filter(Boolean)
    .join(' · ');

  // 검차는 값보다 "언제 누가 가나"가 먼저다. 매물은 상사에서 적어 둔 메모가 먼저다.
  const st = statusOf(r);

  /*
    사진이 없는 자리에 이유를 적는다.

    "왜 사진이 없냐"는 물음이 나온 자리다. 진단을 가야 사진이 생기는데, 취소된
    건은 아무도 안 갔으니 사진이 있을 수가 없다. 빈 네모만 두면 사진이 빠진
    것처럼 보이고, 없는 사진을 찾으러 사람이 움직인다.
  */
  const noPhotoWhy = r.kind === 'booking'
    ? (r.status === 'CANCELLED' ? '취소' : r.hasReport ? '사진 없음' : '진단 전')
    : '사진 없음';

  const sub = r.kind === 'booking'
    ? [r.visitAt ? `방문 ${String(r.visitAt).slice(0, 16).replace('T', ' ')}` : null, r.driver].filter(Boolean).join(' · ')
    : r.memo ?? '';

  const price = r.price == null
    ? <span className="font-medium text-slate-300">미정</span>
    : manWon(r.price);

  return (
    <div className="flex items-center gap-3 border-b border-slate-100 px-3 py-2.5 last:border-b-0 hover:bg-slate-50/70">
      <div className="h-[58px] w-[78px] shrink-0 overflow-hidden rounded-lg bg-slate-100 sm:h-[64px] sm:w-[92px]">
        {r.photo ? (
          <img src={r.photo} alt="" loading="lazy" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-slate-300">
            <Car size={18} />
            <span className="text-[9px] font-semibold leading-none">{noPhotoWhy}</span>
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5">
          <span
            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
              r.kind === 'item' ? 'bg-indigo-50 text-indigo-600' : 'bg-emerald-50 text-emerald-600'
            }`}
          >
            {r.kind === 'item' ? '매물' : '검차'}
          </span>
          <span className="truncate text-sm font-bold text-slate-900">{r.title ?? '차명 미정'}</span>
          {/* 진단이 붙은 차는 한눈에 — 상사에서 값을 매길 때 가장 먼저 보는 것이다 */}
          {r.hasReport && <ShieldCheck size={13} className="shrink-0 text-emerald-500" />}
          {r.kind === 'item' && !r.accident && (
            <span className="shrink-0 text-[10px] font-semibold text-slate-400">무사고</span>
          )}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-slate-400">
          {r.carNumber ?? '번호 미정'}
          {spec && ` · ${spec}`}
        </p>
        {sub && <p className="truncate text-[11px] text-slate-400">{sub}</p>}
        {r.parking && (
          <p className="flex items-center gap-1 truncate text-[11px] text-slate-500 lg:hidden">
            <MapPin size={10} className="shrink-0 text-slate-400" />
            {r.parking.where} · {r.parking.status}
          </p>
        )}
        {/* 좁은 화면에는 칸이 안 들어간다 — 값만 제목 밑으로 내린다 */}
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400 lg:hidden">
          {st && <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${st.tone}`}>{st.label}</span>}
          <span className="font-black text-indigo-600">{price}</span>
          {r.ownerName ? ` · ${r.ownerName}` : ''} · {shortDate(r.at)}
        </p>
      </div>

      {/* 주차 자리는 비즈 주차관리에서 온다 — 카비어는 이 값을 모른다 */}
      <span className="hidden w-28 shrink-0 lg:block">
        {r.parking ? (
          <span className="flex items-center gap-1 text-[11px] text-slate-600">
            <MapPin size={11} className="shrink-0 text-slate-400" />
            <span className="truncate" title={`${r.parking.where} · ${r.parking.status}`}>{r.parking.where}</span>
          </span>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </span>
      <span className="hidden w-20 shrink-0 text-center lg:block">
        {st ? (
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${st.tone}`}>{st.label}</span>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </span>
      <span className="hidden w-24 shrink-0 text-right text-sm font-black text-indigo-600 lg:block">{price}</span>
      <span className="hidden w-24 shrink-0 truncate text-right text-xs text-slate-500 lg:block">
        {r.ownerName ?? '-'}
      </span>
      <span className="hidden w-16 shrink-0 text-right text-[11px] text-slate-400 lg:block">{shortDate(r.at)}</span>

      {/*
        단추는 그 줄에 뜻이 있을 때만 둔다.

        매물은 판매완료(되돌리기), 진단 끝난 검차는 매물 올리기. 끝난 줄에 단추를
        깔면 되돌릴 수 없는 것을 되돌리려다 오류만 본다. 숨기기는 일부러 없다 —
        전체매물에서 차가 사라지는 일이라 상사에서 누를 자리가 아니다.
      */}
      {canAct && (
        <span className="hidden w-24 shrink-0 justify-end gap-1 lg:flex">
          {r.kind === 'item' && (r.status === 'active' || r.status === 'pending' || r.status === 'sold') && (
            <button
              onClick={onSold}
              disabled={busy}
              className={`rounded-lg px-2 py-1 text-[11px] font-bold transition-colors disabled:opacity-40 ${
                r.status === 'sold'
                  ? 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  : 'bg-slate-700 text-white hover:bg-slate-600'
              }`}
            >
              {busy ? '…' : r.status === 'sold' ? '되돌리기' : '판매완료'}
            </button>
          )}
          {r.kind === 'booking' && r.status === 'COMPLETED' && (
            <button
              onClick={onList}
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white transition-colors hover:bg-indigo-500 disabled:opacity-40"
            >
              매물로
            </button>
          )}
        </span>
      )}
    </div>
  );
}
