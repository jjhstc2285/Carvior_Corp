import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Car, Check, FileText, Pencil, RefreshCw, Search, ShieldCheck, Users,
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

  useEffect(() => {
    void load();
  }, [load]);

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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-slate-800">
            <Car size={18} className="text-indigo-500" />
            상사매물
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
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
          onClick={() => void load()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          새로고침
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-700">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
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

      <div className="flex flex-wrap items-center gap-2">
        {([
          ['all', '전체', counts.all],
          ['item', '매물', counts.item],
          ['booking', '검차 신청', counts.booking],
        ] as [KindFilter, string, number][]).map(([k, label, n]) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              kind === k
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {label} {n}
          </button>
        ))}

        {owners.length > 1 && (
          <select
            value={owner}
            onChange={e => setOwner(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600"
          >
            <option value="all">담당자 전체</option>
            {owners.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        )}

        <div className="relative ml-auto">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="차량번호 · 차명 · 담당자"
            className="w-56 rounded-lg border border-slate-200 py-1.5 pl-7 pr-2.5 text-xs text-slate-700 placeholder:text-slate-400"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[1100px] text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
              <th className="px-2.5 py-2 text-left font-semibold">구분</th>
              <th className="px-2.5 py-2 text-left font-semibold">차량번호</th>
              <th className="px-2.5 py-2 text-left font-semibold">사진</th>
              <th className="px-2.5 py-2 text-left font-semibold">차명 · 메모</th>
              <th className="px-2.5 py-2 text-center font-semibold">무사고</th>
              <th className="px-2.5 py-2 text-center font-semibold">성능</th>
              <th className="px-2.5 py-2 text-center font-semibold">년식</th>
              <th className="px-2.5 py-2 text-right font-semibold">주행</th>
              <th className="px-2.5 py-2 text-center font-semibold">연료</th>
              <th className="px-2.5 py-2 text-center font-semibold">미션</th>
              <th className="px-2.5 py-2 text-center font-semibold">색상</th>
              <th className="px-2.5 py-2 text-right font-semibold">가격</th>
              <th className="px-2.5 py-2 text-left font-semibold">담당자</th>
              <th className="px-2.5 py-2 text-center font-semibold">등록</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={14} className="px-3 py-10 text-center text-slate-400">불러오는 중…</td></tr>
            )}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={14} className="px-3 py-10 text-center text-slate-400">
                  {data?.rows.length ? '찾는 차가 없습니다.' : '아직 올라온 차가 없습니다.'}
                </td>
              </tr>
            )}
            {!loading && rows.map(r => (
              <tr key={`${r.kind}-${r.id}`} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                <td className="whitespace-nowrap px-2.5 py-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    r.kind === 'item' ? 'bg-indigo-50 text-indigo-600' : 'bg-emerald-50 text-emerald-600'
                  }`}>
                    {r.kind === 'item' ? '매물' : '검차'}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 font-semibold text-slate-700">
                  {r.carNumber ?? <span className="text-slate-300">미정</span>}
                </td>
                <td className="px-2.5 py-2">
                  {r.photo
                    ? <img src={r.photo} alt="" loading="lazy" className="h-10 w-14 rounded object-cover" />
                    : <div className="flex h-10 w-14 items-center justify-center rounded bg-slate-100 text-slate-300">
                        <Car size={14} />
                      </div>}
                </td>
                <td className="px-2.5 py-2">
                  <p className="font-medium text-slate-800">{r.title ?? '-'}</p>
                  {r.kind === 'booking'
                    ? <p className="mt-0.5 text-[11px] text-slate-400">
                        {r.visitAt ? `방문 ${r.visitAt}` : ''}{r.driver ? ` · ${r.driver}` : ''}
                      </p>
                    : r.memo && <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">{r.memo}</p>}
                </td>
                <td className="px-2.5 py-2 text-center">
                  {r.kind === 'booking'
                    ? <span className="text-slate-300">-</span>
                    : r.accident
                      ? <span className="text-[11px] font-semibold text-rose-500">사고</span>
                      : <span className="text-[11px] font-semibold text-slate-500">무사고</span>}
                </td>
                <td className="px-2.5 py-2 text-center">
                  {r.hasReport
                    ? <ShieldCheck size={14} className="mx-auto text-emerald-500" />
                    : <FileText size={14} className="mx-auto text-slate-200" />}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 text-center text-slate-600">{r.year ?? '-'}</td>
                <td className="whitespace-nowrap px-2.5 py-2 text-right text-slate-600">
                  {r.mileage == null ? '-' : `${r.mileage.toLocaleString()}km`}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 text-center text-slate-600">{r.fuel ?? '-'}</td>
                <td className="whitespace-nowrap px-2.5 py-2 text-center text-slate-600">{r.transmission ?? '-'}</td>
                <td className="whitespace-nowrap px-2.5 py-2 text-center text-slate-600">{r.color ?? '-'}</td>
                <td className="whitespace-nowrap px-2.5 py-2 text-right font-semibold text-slate-800">
                  {manWon(r.price)}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2">
                  <span className="flex items-center gap-1 text-slate-600">
                    <Users size={11} className="text-slate-300" />
                    {r.ownerName ?? '-'}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2.5 py-2 text-center text-slate-400">{shortDate(r.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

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
