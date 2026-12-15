import { useMemo, useState } from 'react';
import { AlertTriangle, Ban, Loader2, RotateCcw, Star } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { claimLabel, type Claim, type Excluded, type Inspection, type Review } from './types';

/**
 * 평가사 기록.
 *
 * "저 사람 좀 그런 것 같다" 를 숫자로 바꾸는 자리다. 우리 상사가 맡긴 건만 센다 —
 * 카비어 전체 평점은 카비어가 보는 것이고, 우리에게 필요한 건 **우리 차를 어떻게
 * 봤는가**다.
 *
 * 성사율 = 끝까지 간 비율(완료 ÷ (완료+취소)). 취소에는 평가사 탓이 아닌 것도 섞여
 * 있으므로 이 숫자 하나로 사람을 자르면 안 된다 — 그래서 클레임 수를 옆에 같이 둔다.
 */

interface Row {
  id: string;
  name: string;
  total: number;
  done: number;
  cancelled: number;
  open: number;
  claims: Claim[];
  reviews: Review[];
  excluded: Excluded | null;
}

function rate(done: number, cancelled: number): number | null {
  const closed = done + cancelled;
  if (!closed) return null;
  return Math.round((done / closed) * 100);
}

export default function DriverRecord({
  rows,
  claims,
  reviews,
  excluded,
  isAdmin,
  onChanged,
}: {
  rows: Inspection[];
  claims: Claim[];
  reviews: Review[];
  excluded: Excluded[];
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Row | null>(null);
  const [reason, setReason] = useState('');

  const data = useMemo<Row[]>(() => {
    const byId = new Map<string, Row>();
    /* 번호가 없는 옛 건은 이름으로 묶는다 — 없는 사람으로 치면 통계가 비어 보인다 */
    const keyOf = (id?: string | null, name?: string | null) => (id ? `#${id}` : `@${name ?? ''}`);

    for (const r of rows) {
      if (!r.assignedDriverName) continue;
      const key = keyOf(r.assignedDriverId, r.assignedDriverName);
      const row = byId.get(key) ?? {
        id: r.assignedDriverId ?? '',
        name: r.assignedDriverName,
        total: 0, done: 0, cancelled: 0, open: 0,
        claims: [], reviews: [], excluded: null,
      };
      row.total += 1;
      if (r.status === 'COMPLETED') row.done += 1;
      else if (r.status === 'CANCELLED') row.cancelled += 1;
      else row.open += 1;
      byId.set(key, row);
    }
    for (const c of claims) {
      const key = keyOf(c.driverId, c.driverName);
      byId.get(key)?.claims.push(c);
    }
    for (const v of reviews) {
      const key = keyOf(v.driverId, v.driverName);
      byId.get(key)?.reviews.push(v);
    }
    for (const e of excluded) {
      const row = byId.get(`#${e.driverId}`);
      if (row) row.excluded = e;
    }
    // 문제가 많은 사람이 위로. 그다음 많이 맡긴 순.
    return [...byId.values()].sort((a, b) => b.claims.length - a.claims.length || b.total - a.total);
  }, [rows, claims, reviews, excluded]);

  const exclude = async (row: Row) => {
    setBusy(row.id || row.name);
    setError(null);
    try {
      await api('/carvior/excluded-drivers', {
        method: 'POST',
        body: { driverId: row.id, driverName: row.name, reason: reason.trim() },
      });
      setAsking(null);
      setReason('');
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '빼 두지 못했습니다.');
    } finally {
      setBusy(null);
    }
  };

  const restore = async (row: Row) => {
    setBusy(row.id || row.name);
    setError(null);
    try {
      await api(`/carvior/excluded-drivers/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '되돌리지 못했습니다.');
    } finally {
      setBusy(null);
    }
  };

  if (data.length === 0) {
    return (
      <div className="rounded-2xl bg-white py-14 text-center ring-1 ring-slate-200">
        <p className="text-sm font-semibold text-slate-500">아직 배정된 평가사가 없습니다.</p>
        <p className="mt-1 text-xs text-slate-400">검차를 맡기고 평가사가 배정되면 여기에 쌓입니다.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
          <AlertTriangle size={13} className="mt-px shrink-0" />{error}
        </p>
      )}

      <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-500">
        우리 상사가 맡긴 건만 셉니다. <b className="text-slate-700">성사율</b>은 끝까지 간 비율(완료 ÷ 완료+취소)이라
        평가사 탓이 아닌 취소도 섞입니다 — 이 숫자 하나로 판단하지 마시고 옆의 문제 건수와 같이 보세요.
      </p>

      <div className="grid gap-3 lg:grid-cols-2">
        {data.map(row => {
          const r = rate(row.done, row.cancelled);
          const avg = row.reviews.length
            ? Math.round((row.reviews.reduce((a, v) => a + v.rating, 0) / row.reviews.length) * 10) / 10
            : null;
          const over = row.claims.filter(c => c.kind === 'OVER').length;
          const wrong = row.claims.filter(c => c.kind === 'WRONG').length;
          const key = row.id || row.name;

          return (
            <div
              key={key}
              className={`rounded-2xl bg-white p-4 ring-1 ${row.excluded ? 'ring-rose-200' : 'ring-slate-200'}`}
            >
              <div className="mb-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    {row.name}
                    {row.excluded && (
                      <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600">
                        빼 둠
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                    <span>맡긴 건 {row.total}</span>
                    {avg != null && (
                      <span className="flex items-center gap-0.5 text-amber-600">
                        <Star size={10} fill="currentColor" /> {avg} ({row.reviews.length})
                      </span>
                    )}
                  </p>
                </div>
                {isAdmin && (
                  row.excluded ? (
                    <button
                      onClick={() => void restore(row)}
                      disabled={busy === key}
                      className="flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1.5 text-[11px] font-bold text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-400 disabled:opacity-40"
                    >
                      {busy === key ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
                      다시 받기
                    </button>
                  ) : (
                    <button
                      onClick={() => { setAsking(row); setReason(''); setError(null); }}
                      disabled={!row.id}
                      title={row.id ? '' : '옛 건이라 평가사 번호가 없어 뺄 수 없습니다'}
                      className="flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1.5 text-[11px] font-bold text-slate-500 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200 disabled:opacity-30"
                    >
                      <Ban size={11} /> 빼 두기
                    </button>
                  )
                )}
              </div>

              <div className="grid grid-cols-4 gap-2 text-center">
                <Cell label="성사율" value={r == null ? '-' : `${r}%`} tone={r != null && r < 60 ? 'bad' : 'plain'} />
                <Cell label="완료" value={String(row.done)} tone="plain" />
                <Cell label="과진단" value={String(over)} tone={over > 0 ? 'bad' : 'plain'} />
                <Cell label="오진단" value={String(wrong)} tone={wrong > 0 ? 'bad' : 'plain'} />
              </div>

              {row.claims.length > 0 && (
                <ul className="mt-3 space-y-1 border-t border-slate-100 pt-2.5">
                  {row.claims.slice(0, 3).map(c => (
                    <li key={c.id} className="flex gap-1.5 text-[11px]">
                      <span className="shrink-0 font-bold text-rose-600">{claimLabel(c.kind)}</span>
                      <span className="min-w-0 flex-1 truncate text-slate-500">{c.note}</span>
                      <span className="shrink-0 font-mono text-slate-300">{c.carNumber}</span>
                    </li>
                  ))}
                  {row.claims.length > 3 && (
                    <li className="text-[11px] text-slate-400">그 밖에 {row.claims.length - 3}건</li>
                  )}
                </ul>
              )}

              {row.excluded && (
                <p className="mt-2.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
                  <b>빼 둔 이유</b> {row.excluded.reason}
                </p>
              )}

              {asking?.name === row.name && (
                <div className="mt-3 rounded-xl bg-slate-50 p-3">
                  <p className="mb-1.5 text-[11px] font-bold text-slate-700">왜 빼시나요?</p>
                  <input
                    value={reason}
                    onChange={e => setReason(e.target.value)}
                    autoFocus
                    placeholder="예) 과진단 3건 — 고객 항의 반복"
                    className="w-full rounded-lg bg-white px-2.5 py-2 text-xs outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    배정 창에서 이분이 안 보이게 됩니다. <b className="text-slate-600">카비어 자동배정은 아직 이걸 모릅니다</b> —
                    자동으로 붙는 건 그대로 올 수 있습니다.
                  </p>
                  <div className="mt-2 flex gap-1.5">
                    <button
                      onClick={() => void exclude(row)}
                      disabled={busy === key || !reason.trim()}
                      className="flex-1 rounded-lg bg-rose-600 py-2 text-[11px] font-bold text-white hover:bg-rose-500 disabled:opacity-40"
                    >
                      빼 두기
                    </button>
                    <button
                      onClick={() => setAsking(null)}
                      className="rounded-lg bg-white px-3 py-2 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200"
                    >
                      그만두기
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Cell({ label, value, tone }: { label: string; value: string; tone: 'plain' | 'bad' }) {
  return (
    <div className={`rounded-xl py-2 ${tone === 'bad' ? 'bg-rose-50' : 'bg-slate-50'}`}>
      <p className={`text-base font-bold leading-none ${tone === 'bad' ? 'text-rose-600' : 'text-slate-800'}`}>
        {value}
      </p>
      <p className="mt-1 text-[10px] text-slate-400">{label}</p>
    </div>
  );
}
