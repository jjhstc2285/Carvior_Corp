import { useCallback, useEffect, useRef, useState } from 'react';
import { FileCheck2, Loader2, Trash2, Upload } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Inspection } from './types';

/**
 * 법정 성능·상태점검기록부.
 *
 * 성능점검업체가 발급해 주는 서류다. 카비어(검차)가 만들지도 쓰지도 않으므로 **우리
 * DB 에 둔다** — 연동이 끊겨도 상사가 자기 서류를 찾을 수 있어야 한다.
 *
 * 한 건에 한 장만 둔다. 두 장이 있으면 어느 것이 진짜인지 모르게 되고, 매물에 잘못된
 * 것을 올리는 사고는 돌이킬 수 없다. 다시 올리면 바뀐다.
 */

interface Doc {
  id: string;
  kind: string;
  url: string;
  originalName: string;
  createdAt: string;
  uploadedBy?: { name: string } | null;
}

export default function PerformanceDocRow({ row }: { row: Inspection }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await api<Doc[]>(`/carvior/inspections/${row.id}/documents`);
      setDoc(rows.find(d => d.kind === 'PERFORMANCE') ?? null);
      setError(null);
    } catch (e) {
      setDoc(null);
      setError(e instanceof ApiError ? e.message : null);
    } finally {
      setLoading(false);
    }
  }, [row.id]);

  useEffect(() => { void load(); }, [load]);

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('carNumber', row.carNumber);
      form.append('kind', 'PERFORMANCE');
      await api(`/carvior/inspections/${row.id}/documents`, { method: 'POST', formData: form });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '올리지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/carvior/inspections/${row.id}/documents/PERFORMANCE`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '지우지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
        <FileCheck2 size={14} />
      </span>
      <div className="min-w-0 flex-1 text-xs">
        <p className="mb-0.5 text-[11px] font-semibold text-slate-400">성능점검기록부</p>

        {loading ? (
          <p className="text-slate-400">불러오는 중…</p>
        ) : doc ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <a
              href={doc.url}
              target="_blank"
              rel="noreferrer"
              className="truncate font-semibold text-indigo-600 hover:underline"
            >
              {doc.originalName}
            </a>
            <span className="text-[11px] text-slate-400">
              {doc.uploadedBy?.name ? `${doc.uploadedBy.name} 올림` : ''}
            </span>
          </div>
        ) : (
          <p className="text-slate-400">아직 올리지 않았습니다.</p>
        )}

        <input
          ref={pick}
          type="file"
          accept="application/pdf,image/*"
          className="hidden"
          onChange={e => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void upload(f);
          }}
        />
        <div className="mt-1.5 flex items-center gap-1.5">
          <button
            onClick={() => pick.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-400 disabled:opacity-40"
          >
            {busy ? <Loader2 size={11} className="animate-spin" /> : <Upload size={11} />}
            {doc ? '바꾸기' : '올리기'}
          </button>
          {doc && (
            <button
              onClick={() => void remove()}
              disabled={busy}
              className="rounded-lg bg-white p-1.5 text-slate-400 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200 disabled:opacity-40"
              title="지우기"
            >
              <Trash2 size={11} />
            </button>
          )}
        </div>

        {error && <p className="mt-1 text-[11px] font-medium text-rose-600">{error}</p>}
      </div>
    </div>
  );
}
