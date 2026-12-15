import { useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { CLAIM_KINDS, type Claim, type Inspection } from './types';

/**
 * 과진단·오진단 같은 문제 제기.
 *
 * 전에는 이런 말이 전화와 단톡방에만 남았다. 같은 평가사에게 같은 문제가 반복돼도
 * 숫자로 꺼낼 수가 없어서 "저 사람 좀 그런 것 같다" 는 느낌 말고는 근거가 없었다.
 *
 * ⚠ 이건 **우리 기록**이지 카비어에 올리는 이의제기가 아니다. 바로 올라가면 적는
 *   사람이 조심하게 되어 솔직한 기록이 안 남는다. 그 말을 화면에도 적어 둔다 —
 *   안 적으면 "이거 쓰면 카비어랑 싸우는 거 아니냐" 고 아무도 안 쓴다.
 */
export default function ClaimModal({
  row,
  claim,
  onClose,
  onDone,
}: {
  row: Inspection;
  claim: Claim | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [kind, setKind] = useState(claim?.kind ?? '');
  const [note, setNote] = useState(claim?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/carvior/inspections/${row.id}/claim`, {
        method: 'POST',
        body: {
          kind,
          note: note.trim(),
          carNumber: row.carNumber,
          driverId: row.assignedDriverId ?? '',
          driverName: row.assignedDriverName ?? '',
        },
      });
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '적지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const drop = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/carvior/inspections/${row.id}/claim`, { method: 'DELETE' });
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '지우지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">이 검차에 문제가 있었나요?</h3>
            <p className="text-[11px] text-slate-500">
              <span className="font-mono font-semibold">{row.carNumber}</span>
              {row.assignedDriverName ? ` · ${row.assignedDriverName} 평가사` : ''}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
            <X size={18} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {error && (
            <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              <AlertTriangle size={13} className="mt-px shrink-0" />{error}
            </p>
          )}

          <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
            여기 적는 말은 <b className="text-slate-700">우리 상사 기록</b>입니다. 카비어로 바로 가지 않습니다 —
            쌓인 것을 보고 대표님이 판단해서 말씀하시면 됩니다. 평가사별로 몇 번 있었는지는
            <b className="text-slate-700"> 평가사 기록</b>에서 보실 수 있습니다.
          </p>

          <div>
            <p className="mb-1.5 text-xs font-bold text-slate-700">어떤 문제였나요</p>
            <div className="space-y-1.5">
              {CLAIM_KINDS.map(k => (
                <label
                  key={k.key}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl px-3.5 py-2.5 ring-1 transition-colors ${
                    kind === k.key ? 'bg-indigo-50 ring-indigo-300' : 'bg-white ring-slate-200 hover:ring-indigo-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="claim-kind"
                    checked={kind === k.key}
                    onChange={() => setKind(k.key)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600"
                  />
                  <span className="min-w-0 text-xs">
                    <b className="text-slate-800">{k.label}</b>
                    {k.hint && <span className="ml-1.5 text-slate-400">{k.hint}</span>}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-bold text-slate-700">무슨 일이 있었나요</p>
            <textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              rows={4}
              placeholder="예) 하부 부식으로 적혀 있었는데 리프트에 올려 보니 멀쩡했습니다."
              className="w-full resize-none rounded-xl bg-white px-3 py-2 text-xs outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              나중에 보실 분이 알아볼 수 있게 한 줄이면 충분합니다.
            </p>
          </div>
        </div>

        <footer className="flex items-center gap-2 border-t border-slate-100 px-5 py-4">
          {claim && (
            <button
              onClick={() => void drop()}
              disabled={busy}
              className="rounded-xl bg-white p-3 text-slate-400 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200 disabled:opacity-40"
              title="적어 둔 것 지우기"
            >
              <Trash2 size={16} />
            </button>
          )}
          <button
            onClick={() => void save()}
            disabled={busy || !kind || !note.trim()}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            {claim ? '고쳐 적기' : '적어 두기'}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
