import { useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock, XCircle } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { isValidBizNumber } from '../../lib/bizNumber';

/**
 * 내 상사 개설 신청이 어떻게 됐는지 — 로그인 전에 보는 자리.
 *
 * 이게 없을 때는 신청하고 나면 **깜깜했다.** "접수됐습니다" 를 한 번 보고 끝이고,
 * 사흘 뒤에 궁금해져도 확인할 길이 없어 전화를 거는 수밖에 없었다. 반려된 경우는
 * 더 나빴다 — 반려 사유는 DB 에만 적히고, 신청하신 분은 영영 모른 채 기다린다.
 *
 * 본인 확인은 **연락처 + 사업자등록번호 둘 다**. 연락처 하나면 아무 번호나 넣어 보며
 * 남의 상호와 진행 상태를 긁을 수 있다. 둘 다 아는 사람은 사실상 본인뿐이다.
 */

type Status = 'PENDING' | 'APPROVED' | 'REJECTED';

interface Result {
  shopName: string;
  ownerName: string;
  status: Status;
  opened: boolean;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

const PHONE_PATTERN = /^[0-9-]{9,20}$/;

export default function OwnerSignupStatus({ onBack }: { onBack: () => void }) {
  const [phone, setPhone] = useState('');
  const [bizNumber, setBizNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const look = async () => {
    if (!PHONE_PATTERN.test(phone.trim())) return setError('신청하실 때 적으신 연락처를 입력해 주세요.');
    if (!isValidBizNumber(bizNumber)) return setError('사업자등록번호 열 자리를 다시 확인해 주세요.');

    setBusy(true);
    setError(null);
    try {
      setResult(
        await api<Result>('/auth/owner-signup/status', {
          method: 'POST',
          body: { phone: phone.trim(), bizNumber: bizNumber.trim() },
          // 로그인 전이다 — 401 이 나도 로그인 화면으로 튕기면 안 된다.
          skipAuthRedirect: true,
        }),
      );
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiError ? e.message : '조회하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const INPUT =
    'h-11 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-sm text-slate-900 outline-none transition ' +
    'placeholder:text-slate-400 focus:border-violet-500 focus:bg-white focus:ring-4 focus:ring-violet-500/10';

  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('ko-KR') : '');

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      <button onClick={onBack} className="mb-3 flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-slate-600">
        <ArrowLeft size={13} /> 돌아가기
      </button>

      <h2 className="text-base font-bold text-slate-800">신청 상태 확인</h2>
      <p className="mt-1 mb-4 text-xs leading-relaxed text-slate-500">
        상사 개설 신청이 어디까지 갔는지 알려 드립니다. 신청하실 때 적으신 연락처와 사업자등록번호를 그대로 넣어 주세요.
      </p>

      <div className="mb-3">
        <label className="mb-1 block text-xs font-semibold text-slate-500">연락처</label>
        <input
          value={phone}
          onChange={e => { setPhone(e.target.value); setError(null); }}
          placeholder="010-0000-0000"
          inputMode="tel"
          className={INPUT}
        />
      </div>
      <div className="mb-4">
        <label className="mb-1 block text-xs font-semibold text-slate-500">사업자등록번호</label>
        <input
          value={bizNumber}
          onChange={e => { setBizNumber(e.target.value); setError(null); }}
          placeholder="000-00-00000"
          inputMode="numeric"
          onKeyDown={e => { if (e.key === 'Enter') void look(); }}
          className={INPUT}
        />
      </div>

      {error && <p className="mb-2 text-xs font-medium text-red-500">{error}</p>}

      <button
        onClick={() => void look()}
        disabled={busy}
        className="h-12 w-full rounded-xl bg-violet-600 text-[15px] font-bold text-white transition hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-violet-100 disabled:text-violet-400"
      >
        {busy ? '확인 중…' : '확인하기'}
      </button>

      {result && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <p className="text-sm font-bold text-slate-800">{result.shopName}</p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            {result.ownerName} 대표님 · {day(result.createdAt)} 신청
          </p>

          <div className="mt-3 border-t border-slate-200 pt-3">
            {result.status === 'PENDING' && (
              <div className="flex items-start gap-2">
                <Clock size={15} className="mt-0.5 shrink-0 text-amber-500" />
                <div>
                  <p className="text-[13px] font-bold text-slate-800">확인 중입니다</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500">
                    사업자등록증까지 잘 받았습니다. 카비어에서 적어 주신 번호로 확인 전화를 드린 뒤 상사를 열어 드립니다.
                    영업일 기준 하루 안에 연락이 없으면 070-4138-2017 로 전화 주세요.
                  </p>
                </div>
              </div>
            )}

            {result.status === 'APPROVED' && (
              <div className="flex items-start gap-2">
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-500" />
                <div>
                  <p className="text-[13px] font-bold text-slate-800">
                    {result.opened ? '상사가 열렸습니다' : '승인됐습니다 — 상사를 여는 중입니다'}
                  </p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500">
                    {result.opened ? (
                      <>
                        대표님 <b>아이디와 첫 비밀번호</b>는 카비어에서 따로 전해 드립니다. 아직 못 받으셨으면
                        전화 주세요 — 다시 발급해 드립니다. 들어오신 뒤에는 비밀번호부터 바꿔 주세요.
                      </>
                    ) : (
                      <>
                        새 자료방을 만드는 중입니다. 몇 분 걸립니다 — 잠시 뒤 다시 확인해 주세요.
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}

            {result.status === 'REJECTED' && (
              <div className="flex items-start gap-2">
                <XCircle size={15} className="mt-0.5 shrink-0 text-red-500" />
                <div>
                  <p className="text-[13px] font-bold text-slate-800">열어 드리지 못했습니다</p>
                  {result.reviewNote && (
                    <p className="mt-1 rounded-lg bg-white px-2.5 py-2 text-[11.5px] leading-relaxed text-slate-600">
                      {result.reviewNote}
                    </p>
                  )}
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-500">
                    고쳐서 다시 신청하실 수 있습니다. 어떤 점이 걸렸는지 통화로 말씀드리는 편이 빠릅니다 —
                    070-4138-2017.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <p className="mt-3 text-center text-[11px] leading-relaxed text-slate-400">
        급하시면 바로 전화 주셔도 됩니다 —{' '}
        <a href="tel:07041382017" className="font-semibold text-slate-500 underline-offset-2 hover:text-violet-600 hover:underline">
          070-4138-2017
        </a>
      </p>
    </div>
  );
}
