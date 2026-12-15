import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FileText, Plus, RefreshCw, Search } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import InspectionOrderModal from './InspectionOrderModal';

/**
 * 검차 관리 — 카비어 평가사에게 맡긴 차들.
 *
 * 전에는 검차를 맡기는 자리가 **매입 관리 안에만** 있었다. 매입으로 잡아 둔 차가 아니면
 * 맡길 방법이 없었고, 맡긴 뒤에 어떻게 됐는지(배정됐는지·리포트가 올라왔는지)는
 * 아예 볼 자리가 없어서 카비어에 전화로 물어야 했다. 서버에는 이미 그 목록을 받아오는
 * 자리가 있었는데(GET /carvior/inspections) 화면만 없었다.
 *
 * 맡기는 건 관리자만 — 누르면 진단비가 상사 청구액에 올라간다.
 * 보는 건 전 직원 — 리포트는 다 같이 봐야 쓸모가 있다.
 */

interface Inspection {
  id: number;
  carNumber: string;
  carModel: string | null;
  status: string;
  /** 저쪽이 만들어 주는 한국어 상태 — 여기서 또 매핑하면 두 군데가 어긋난다 */
  statusLabel: string;
  preferredDateTime: string | null;
  /** 배정된 평가사 이름. 배정 전이면 없다 */
  assignedDriverName: string | null;
  dealerName: string | null;
  mileage: number | null;
  /** 진단이 끝나고 리포트가 올라오면 생긴다 */
  reportUrl: string | null;
  createdAt: string;
}

/** 상태 칩 색 — 상태 글자는 저쪽 것을 그대로 쓰고, 색만 여기서 고른다. */
function statusTone(status: string): string {
  if (status === 'COMPLETED') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'CANCELLED') return 'bg-slate-100 text-slate-500 border-slate-200';
  if (status === 'PENDING') return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-indigo-50 text-indigo-700 border-indigo-200';
}

function shortDateTime(value: string | null): string {
  if (!value) return '-';
  // 저쪽은 "2026-12-20 14:00" 또는 ISO 로 준다. 둘 다 앞 16글자가 쓸 만하다.
  return value.replace('T', ' ').slice(5, 16);
}

const FILTERS: { key: string; label: string; match: (s: string) => boolean }[] = [
  { key: 'all', label: '전체', match: () => true },
  { key: 'open', label: '진행 중', match: s => s !== 'COMPLETED' && s !== 'CANCELLED' },
  { key: 'unassigned', label: '배정 대기', match: s => s === 'PENDING' },
  { key: 'done', label: '완료', match: s => s === 'COMPLETED' },
];

export default function InspectionModule({ role }: { role: 'EMPLOYEE' | 'ADMIN' }) {
  const isAdmin = role === 'ADMIN';
  const [rows, setRows] = useState<Inspection[]>([]);
  const [loading, setLoading] = useState(true);
  /** 연동 자체가 막힌 경우(상사에 발주사 계정이 없음 등) — 저쪽이 보낸 이유를 그대로 보여준다 */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<Inspection[]>('/carvior/inspections?limit=200');
      setRows(Array.isArray(data) ? data : []);
      setBlocked(null);
    } catch (e) {
      setRows([]);
      setBlocked(
        e instanceof ApiError
          ? e.message
          : '검차 현황을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const f = FILTERS.find(x => x.key === filter) ?? FILTERS[0];
    const q = query.trim().toLowerCase();
    return rows.filter(r => {
      if (!f.match(r.status)) return false;
      if (!q) return true;
      return [r.carNumber, r.carModel, r.assignedDriverName, r.dealerName]
        .filter(Boolean)
        .some(v => String(v).toLowerCase().includes(q));
    });
  }, [rows, filter, query]);

  // 머리에 걸어 둘 숫자 — 사람들이 가장 먼저 보는 건 "배정 안 된 게 몇 건인가"다.
  const counts = useMemo(
    () => ({
      total: rows.length,
      pending: rows.filter(r => r.status === 'PENDING').length,
      report: rows.filter(r => r.reportUrl).length,
    }),
    [rows],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>
            맡긴 검차 <b className="text-slate-800">{counts.total}</b>건
          </span>
          <span className="text-slate-300">·</span>
          <span>
            배정 대기 <b className="text-amber-600">{counts.pending}</b>건
          </span>
          <span className="text-slate-300">·</span>
          <span>
            리포트 <b className="text-emerald-600">{counts.report}</b>건
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={13} /> 새로고침
          </button>
          {isAdmin && (
            <button
              onClick={() => setOrderOpen(true)}
              className="flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-500"
            >
              <Plus size={14} /> 검차 맡기기
            </button>
          )}
        </div>
      </div>

      {/*
        왜 맡기기가 관리자만인지 한 줄로 적어 둔다 — 안 적으면 직원이 버튼을 못 찾고
        "고장났다"고 말한다. 버튼이 없는 것과 권한이 없는 것은 다르다.
      */}
      {!isAdmin && (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
          검차를 맡기는 건 관리자만 할 수 있습니다 — 누르면 진단비가 청구에 올라갑니다.
          필요하시면 관리자에게 말씀해 주세요. 진행 상태와 리포트는 모두 보실 수 있습니다.
        </p>
      )}

      {blocked && (
        <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          {blocked}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1">
          {FILTERS.map(f => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                filter === f.key
                  ? 'border-indigo-500 bg-indigo-600 font-bold text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="차량번호 · 차명 · 평가사"
            className="w-52 rounded-lg border border-slate-200 py-1.5 pl-7 pr-2 text-xs outline-none focus:border-indigo-400"
          />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
            <tr>
              <th className="px-3 py-2">차량번호</th>
              <th className="px-3 py-2">차명</th>
              <th className="px-3 py-2">검차 일시</th>
              <th className="px-3 py-2">상태</th>
              <th className="px-3 py-2">배정 평가사</th>
              <th className="px-3 py-2">신청자</th>
              <th className="px-3 py-2">리포트</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-slate-400">
                  불러오는 중…
                </td>
              </tr>
            ) : shown.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-slate-400">
                  {rows.length === 0 ? '아직 맡긴 검차가 없습니다.' : '조건에 맞는 건이 없습니다.'}
                </td>
              </tr>
            ) : (
              shown.map(r => (
                <tr key={r.id} className="border-t border-slate-100 hover:bg-slate-50/60">
                  <td className="px-3 py-2 font-mono font-bold text-slate-800">{r.carNumber}</td>
                  <td className="px-3 py-2 text-slate-600">{r.carModel || '-'}</td>
                  <td className="px-3 py-2 text-slate-600">{shortDateTime(r.preferredDateTime)}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusTone(r.status)}`}>
                      {r.statusLabel}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {r.assignedDriverName || <span className="text-amber-600">배정 대기</span>}
                  </td>
                  <td className="px-3 py-2 text-slate-500">{r.dealerName || '-'}</td>
                  <td className="px-3 py-2">
                    {r.reportUrl ? (
                      <a
                        href={r.reportUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline"
                      >
                        <FileText size={12} /> 보기
                      </a>
                    ) : (
                      <span className="text-slate-300">-</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {orderOpen && (
        <InspectionOrderModal
          onClose={() => setOrderOpen(false)}
          onOrdered={() => void load()}
        />
      )}
    </div>
  );
}
