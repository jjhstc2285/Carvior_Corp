import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, FileImage, Loader2, Upload, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import type { Inspection } from './types';
import { shortDateTime } from './types';

/**
 * 명의이전 자동차등록증 — 올리고 보낸다.
 *
 * 매입한 차의 명의가 상사로 넘어오면 그 등록증을 딜러와 차주에게 보내 줘야 한다.
 * 전에는 상사가 카비어에 사진을 넘기고 카비어가 대신 보냈다.
 *
 * 받는 사람마다 **한 번만** 보낼 수 있다(문자는 건당 돈이 나간다). 이미 보낸 쪽은
 * 아예 고를 수 없게 막고, 언제 보냈는지 적어 둔다 — 버튼만 흐려 두면 왜 안 되는지
 * 모른다. 둘 다 안 고르고 사진만 올리면 문자 없이 사진만 바뀐다(잘못 올린 것 정정용).
 */
export default function RegistrationModal({
  row,
  onClose,
  onDone,
}: {
  row: Inspection;
  onClose: () => void;
  onDone: () => void;
}) {
  const sentDealer = row.registrationSentToDealerAt ?? null;
  const sentCustomer = row.registrationSentToCustomerAt ?? null;
  const hasPhoto = !!row.transferredRegistrationUrl;

  const [file, setFile] = useState<File | null>(null);
  const [toDealer, setToDealer] = useState(false);
  const [toCustomer, setToCustomer] = useState(false);
  const [message, setMessage] = useState('이전된 차량등록증을 보내드립니다.');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);

  const nothingToDo = !file && !toDealer && !toCustomer;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      if (file) form.append('photo', file);
      form.append('sendToDealer', toDealer ? 'true' : 'false');
      form.append('sendToCustomer', toCustomer ? 'true' : 'false');
      if (toDealer || toCustomer) form.append('message', message.trim());
      await api(`/carvior/inspections/${row.id}/registration`, { method: 'POST', formData: form });
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '보내지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">명의이전 등록증</h3>
            <p className="text-[11px] text-slate-500">
              <span className="font-mono font-semibold">{row.carNumber}</span> · 받는 분마다 한 번만 보낼 수 있습니다
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
            <X size={18} />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && (
            <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              <AlertTriangle size={13} className="mt-px shrink-0" />{error}
            </p>
          )}

          <section>
            <p className="mb-1.5 text-xs font-bold text-slate-700">등록증 사진</p>
            <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
              {hasPhoto ? (
                <a
                  href={row.transferredRegistrationUrl ?? '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white text-indigo-600 ring-1 ring-slate-200 hover:ring-indigo-300"
                  title="올려 둔 사진 보기"
                >
                  <FileImage size={18} />
                </a>
              ) : (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white text-[10px] font-semibold text-slate-400 ring-1 ring-slate-200">
                  없음
                </span>
              )}
              <p className="min-w-0 flex-1 text-[11px] leading-snug text-slate-500">
                {file ? (
                  <b className="text-slate-700">{file.name}</b>
                ) : hasPhoto ? (
                  '이미 올려 두셨습니다. 그대로 보내시거나, 잘못 올리셨으면 새로 올려 바꾸실 수 있습니다.'
                ) : (
                  '명의가 이전된 자동차등록증 사진을 올려 주세요.'
                )}
              </p>
              <input
                ref={pick}
                type="file"
                accept="image/*,.pdf"
                className="hidden"
                onChange={e => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) setFile(f);
                }}
              />
              <button
                onClick={() => pick.current?.click()}
                disabled={busy}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300 disabled:opacity-40"
              >
                <Upload size={12} /> {hasPhoto || file ? '바꾸기' : '올리기'}
              </button>
            </div>
          </section>

          <section>
            <p className="mb-1.5 text-xs font-bold text-slate-700">누구에게 보낼까요</p>
            <div className="space-y-2">
              <Target
                label="딜러"
                hint={row.contact ? `${row.contact} 로 문자가 갑니다` : '접수 때 적으신 연락처로 갑니다'}
                sentAt={sentDealer}
                checked={toDealer}
                onChange={setToDealer}
                disabled={busy}
              />
              <Target
                label="차주"
                hint="차주 연락처로 문자가 갑니다"
                sentAt={sentCustomer}
                checked={toCustomer}
                onChange={setToCustomer}
                disabled={busy}
              />
            </div>
          </section>

          {(toDealer || toCustomer) && (
            <section>
              <p className="mb-1.5 text-xs font-bold text-slate-700">문자 내용</p>
              <textarea
                value={message}
                onChange={e => setMessage(e.target.value)}
                rows={3}
                className="w-full resize-none rounded-xl bg-white px-3 py-2 text-xs outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </section>
          )}
        </div>

        <footer className="border-t border-slate-100 px-5 py-4">
          <button
            onClick={() => void submit()}
            disabled={busy || nothingToDo}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : null}
            {busy ? '보내는 중…' : toDealer || toCustomer ? '등록증 보내기' : '사진만 저장'}
          </button>
          {nothingToDo && (
            <p className="mt-2 text-center text-[11px] text-slate-400">
              사진을 올리시거나 받는 분을 골라 주세요.
            </p>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** 받는 사람 한 줄. 이미 보낸 쪽은 고를 수 없고, 언제 보냈는지 적어 둔다. */
function Target({
  label, hint, sentAt, checked, onChange, disabled,
}: {
  label: string;
  hint: string;
  sentAt: string | null;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
}) {
  if (sentAt) {
    return (
      <div className="flex items-center gap-2.5 rounded-xl bg-emerald-50 px-3.5 py-2.5">
        <Check size={15} className="shrink-0 text-emerald-600" />
        <span className="min-w-0 text-xs">
          <b className="text-emerald-800">{label}</b>
          <span className="ml-1.5 text-emerald-700">{shortDateTime(sentAt)}에 보냈습니다</span>
        </span>
      </div>
    );
  }
  return (
    <label className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-3.5 py-2.5 ring-1 transition-colors ${
      checked ? 'bg-indigo-50 ring-indigo-300' : 'bg-white ring-slate-200 hover:ring-indigo-300'
    }`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="h-4 w-4 shrink-0 accent-indigo-600"
      />
      <span className="min-w-0 text-xs">
        <b className="text-slate-800">{label}</b>
        <span className="ml-1.5 text-slate-400">{hint}</span>
      </span>
    </label>
  );
}
