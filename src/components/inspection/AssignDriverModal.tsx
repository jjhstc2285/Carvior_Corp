import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Loader2, MapPin, RefreshCw, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Driver, Inspection, Excluded } from './types';
import InspectionMap, { type MapPin as Pin } from './InspectionMap';

/**
 * 평가사 배정.
 *
 * 전에는 상사가 평가사를 고를 수 없어서, 급한 건마다 카비어에 전화를 했다. 저쪽에
 * 이미 "이 건에 보낼 수 있는 사람"을 거리순으로 뽑아 주는 자리가 있었는데 파트너
 * API 에만 안 열려 있었다.
 *
 * 연락처는 안 보여 준다 — 배정 전 평가사 번호가 깔리면 상사가 직접 연락해 일정을
 * 잡고 카비어는 그걸 모르게 된다. 고르면 그 사람 일정에 바로 들어간다.
 */
export default function AssignDriverModal({
  row,
  onClose,
  onAssigned,
}: {
  row: Inspection;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const [rows, setRows] = useState<Driver[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [excluded, setExcluded] = useState<Map<string, Excluded>>(new Map());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      /*
        빼 둔 평가사도 같이 받는다.

        아예 목록에서 지우면 "왜 저 사람이 안 보이지" 가 남는다 — 흐리게 두고 이유를
        적어 두면, 푸실 분이 무엇을 푸는지 알고 푼다.
      */
      const [list, out] = await Promise.all([
        api<Driver[]>(`/carvior/inspections/${row.id}/drivers`),
        api<Excluded[]>('/carvior/excluded-drivers').catch(() => [] as Excluded[]),
      ]);
      setRows(list);
      setExcluded(new Map(out.map(e => [e.driverId, e])));
    } catch (e) {
      setRows([]);
      setExcluded(new Map());
      setError(e instanceof ApiError ? e.message : '평가사를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [row.id]);

  useEffect(() => { void load(); }, [load]);

  /* 차 한 개 + 위치를 아는 평가사들. 위치가 오래된 사람은 저쪽이 null 로 보내 빠진다. */
  const pins: Pin[] = [
    ...(row.lat != null && row.lng != null
      ? [{ id: 'car', lat: row.lat, lng: row.lng, label: row.carNumber, sub: '차가 있는 곳', kind: 'car' as const }]
      : []),
    ...rows
      .filter(d => d.lat != null && d.lng != null && !excluded.has(d.id))
      .map(d => ({
        id: d.id,
        lat: d.lat as number,
        lng: d.lng as number,
        label: d.name,
        sub: d.km == null ? undefined : `약 ${d.km}km`,
        kind: 'driver' as const,
      })),
  ];

  const assign = async (d: Driver) => {
    setBusy(d.id);
    setError(null);
    try {
      await api(`/carvior/inspections/${row.id}/assign`, {
        method: 'PATCH',
        body: { driverId: d.id, driverName: d.name },
      });
      onAssigned();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '배정하지 못했습니다.');
    } finally {
      setBusy(null);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">평가사 배정</h3>
            <p className="text-[11px] text-slate-500">
              <span className="font-mono font-semibold">{row.carNumber}</span>
              {row.address ? ` · ${row.address}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => void load()}
              disabled={loading}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 disabled:opacity-40"
              title="다시 불러오기"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {/*
            어디서 누가 오는지. 거리 숫자만으로는 "30km"가 가까운지 먼지 감이 안 온다 —
            강을 건너야 하는 30km 와 같은 동네 30km 는 다른 일이다.
          */}
          {pins.length > 1 && (
            <div className="mb-4">
              <InspectionMap pins={pins} height={200} />
            </div>
          )}

          {error && (
            <p className="mb-3 flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              <AlertTriangle size={13} className="mt-px shrink-0" />{error}
            </p>
          )}

          {row.assignedDriverName && (
            <p className="mb-3 rounded-xl bg-indigo-50 px-3 py-2 text-xs text-indigo-800">
              지금은 <b>{row.assignedDriverName}</b> 평가사가 맡고 있습니다. 다른 분을 고르면 바뀝니다.
            </p>
          )}

          {loading ? (
            <p className="py-10 text-center text-xs text-slate-400">갈 수 있는 평가사를 찾는 중…</p>
          ) : rows.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-semibold text-slate-500">보낼 수 있는 평가사가 없습니다.</p>
              <p className="mt-1 text-xs text-slate-400">
                이 지역을 담당하는 분이 없거나 모두 쉬는 중입니다. 카비어에 문의해 주세요.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {rows.map(d => {
                const mine = row.assignedDriverName === d.name;
                const out = excluded.get(d.id) ?? null;
                return (
                  <li key={d.id}>
                    <button
                      onClick={() => void assign(d)}
                      disabled={busy !== null || mine || out !== null}
                      className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-3 text-left ring-1 transition-all disabled:opacity-60 ${
                        out
                          ? 'bg-slate-50 ring-slate-200'
                          : mine
                            ? 'bg-indigo-50 ring-indigo-300'
                            : 'bg-white ring-slate-200 hover:ring-indigo-400'
                      }`}
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-600">
                        {d.name.slice(0, 1)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <b className="text-sm text-slate-800">{d.name}</b>
                          {!d.isActive && (
                            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                              쉬는 중
                            </span>
                          )}
                          {d.regionMatch && (
                            <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                              담당 지역
                            </span>
                          )}
                          {out && (
                            <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600">
                              빼 둠
                            </span>
                          )}
                        </span>
                        {out && (
                          <span className="mt-0.5 block truncate text-[11px] text-rose-600">{out.reason}</span>
                        )}
                        <span className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">
                          <MapPin size={11} />
                          {d.km == null ? (
                            '위치 모름'
                          ) : (
                            <>
                              약 {d.km}km
                              {/* 위치가 오래된 사람은 거리를 믿으면 안 된다 — 숫자만 보여 주면 그걸 모른다 */}
                              {!d.locationFresh && <span className="text-amber-600"> · 위치가 오래됐습니다</span>}
                            </>
                          )}
                        </span>
                      </span>
                      {busy === d.id ? (
                        <Loader2 size={16} className="shrink-0 animate-spin text-indigo-500" />
                      ) : mine ? (
                        <Check size={16} className="shrink-0 text-indigo-600" />
                      ) : out ? (
                        <span className="shrink-0 text-[11px] font-semibold text-slate-400">고를 수 없음</span>
                      ) : (
                        <span className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-bold text-white">
                          배정
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="border-t border-slate-100 px-5 py-3">
          <p className="text-[11px] leading-snug text-slate-400">
            가까운 순으로 보여 드립니다. 고르시면 그분 일정에 바로 들어가고 알림이 갑니다.
          </p>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
