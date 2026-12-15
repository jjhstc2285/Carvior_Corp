import { useState } from 'react';
import { createPortal } from 'react-dom';
import { KeyRound, X } from 'lucide-react';
import { changePassword } from '../../lib/auth';
import { ApiError } from '../../lib/api';
import { alertSuccess } from '../../lib/alert';

interface Props {
  onClose: () => void;
}

/**
 * 내 비밀번호 바꾸기.
 *
 * 서버에는 진작 있던 기능인데(`POST /auth/password`) 부르는 화면이 없었다. 그래서 상사를
 * 열고 대표님께 임시 비밀번호를 불러 드려도 **그 임시 비밀번호를 평생 쓰셔야 했다.**
 * 전화로 불러 준 값이 영영 남는 건 안 된다 — 적어 둔 쪽지가 곧 열쇠가 된다.
 */
export default function ChangePasswordModal({ onClose }: Props) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!current) {
      setError('지금 쓰는 비밀번호를 적어 주세요.');
      return;
    }
    if (next.length < 8) {
      setError('새 비밀번호는 8자 이상으로 정해 주세요.');
      return;
    }
    if (next !== again) {
      setError('새 비밀번호가 서로 다릅니다.');
      return;
    }
    if (next === current) {
      setError('지금 쓰는 비밀번호와 같습니다.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await changePassword(current, next);
      await alertSuccess('비밀번호를 바꿨습니다', '다음 로그인부터 새 비밀번호를 쓰시면 됩니다.');
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const INPUT =
    'h-11 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-sm text-slate-900 outline-none transition ' +
    'placeholder:text-slate-300 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-500/10';

  /*
    화면 맨 위에 직접 건다(포털) — TopBar 에 backdrop-blur 가 걸려 있어서, 그 안의
    position:fixed 는 화면이 아니라 헤더 띠 안쪽에 갇힌다. 머리글만 한 줄 보이고
    입력칸은 잘려서 글씨도 못 친다.
  */
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-1.5 text-base font-bold text-slate-800">
              <KeyRound size={16} className="text-indigo-600" />
              비밀번호 변경
            </h2>
            <p className="mt-1 text-xs text-slate-500">임시 비밀번호를 받으셨다면 꼭 바꿔 주세요.</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" aria-label="닫기">
            <X size={16} />
          </button>
        </div>

        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-semibold text-slate-500">지금 쓰는 비밀번호</span>
          <input
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={e => { setCurrent(e.target.value); setError(null); }}
            className={INPUT}
          />
        </label>
        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-semibold text-slate-500">새 비밀번호</span>
          <input
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={e => { setNext(e.target.value); setError(null); }}
            placeholder="8자 이상"
            className={INPUT}
          />
        </label>
        <label className="mb-3 block">
          <span className="mb-1 block text-xs font-semibold text-slate-500">새 비밀번호 확인</span>
          <input
            type="password"
            autoComplete="new-password"
            value={again}
            onChange={e => { setAgain(e.target.value); setError(null); }}
            onKeyDown={e => { if (e.key === 'Enter') void submit(); }}
            className={INPUT}
          />
        </label>

        {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500">{error}</p>}

        <button
          onClick={() => void submit()}
          disabled={busy}
          className="h-11 w-full rounded-xl bg-indigo-600 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          {busy ? '바꾸는 중…' : '비밀번호 바꾸기'}
        </button>
      </div>
    </div>,
    document.body,
  );
}
