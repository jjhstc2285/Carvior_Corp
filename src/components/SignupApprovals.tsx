import { useCallback, useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { UserPlus } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { alertError, alertSuccess, confirmDanger } from '../lib/alert';

interface SignupRequest {
  id: string;
  /** 카카오로 들어오신 분은 없다 — 아이디를 만들지 않으셨다. */
  loginId: string | null;
  /** 'KAKAO' | 'NAVER' | 'LOCAL' — 카카오로 올라온 신청인지 가린다. */
  provider: string | null;
  /** carvior.store 에 적어 두신 상호. "우리 직원이 맞나"를 보실 근거다. */
  carviorCompany: string | null;
  name: string;
  position: string;
  department: string;
  /** 같은 이름의 퇴사자가 있다 — 막지는 않고 알려만 준다 */
  formerEmployee: boolean;
  phone: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

/**
 * 회원가입 승인.
 *
 * 승인하면 그때 계정이 만들어진다 — 그전까지는 로그인되지 않는다.
 */
export default function SignupApprovals() {
  const [rows, setRows] = useState<SignupRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const myReq = ++reqId.current;
    try {
      const data = await api<SignupRequest[]>('/auth/signups?status=PENDING');
      if (myReq !== reqId.current) return;
      setRows(data);
      setError(null);
    } catch (e) {
      if (myReq !== reqId.current) return;
      setError(e instanceof ApiError ? e.message : '가입 신청을 불러오지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const review = async (row: SignupRequest, action: 'approve' | 'reject') => {
    const who = row.loginId ?? row.carviorCompany ?? '카카오 계정';
    if (action === 'reject' && !(await confirmDanger(`${row.name}(${who}) 신청을 반려할까요?`, undefined, '반려'))) {
      return;
    }

    setBusyId(row.id);
    try {
      await api(`/auth/signups/${row.id}/review`, {
        method: 'POST',
        body: { action },
      });
      if (action === 'approve') {
        await alertSuccess(
          `${row.name}님 계정을 만들었습니다`,
          row.loginId
            ? `이제 '${row.loginId}'로 로그인할 수 있습니다.`
            : '이제 카카오로 바로 들어오실 수 있습니다.',
        );
      }
      await load();
    } catch (e) {
      void alertError('처리하지 못했습니다', e instanceof ApiError ? e.message : '');
    } finally {
      setBusyId(null);
    }
  };

  // 대기 중인 신청이 없으면 화면을 차지하지 않는다.
  if (rows.length === 0 && !error) return null;

  return (
    <section className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4">
      <div className="mb-3 flex items-center gap-1.5">
        <UserPlus size={15} className="text-indigo-700" />
        <h3 className="text-sm font-bold text-indigo-900">가입 승인 대기</h3>
        {rows.length > 0 && (
          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">{rows.length}</span>
        )}
      </div>

      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500">{error}</p>}

      <div className="space-y-2">
        {rows.map(r => (
          <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800">
                  {r.name}
                  {r.position && <span className="ml-1 text-xs font-normal text-slate-400">{r.position}</span>}
                  {r.department && (
                    <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                      {r.department}
                    </span>
                  )}
                  {/*
                    퇴사자는 로그인이 막히지만 새 아이디로 다시 신청하면 새 계정이 만들어져
                    그대로 들어온다. 막지 않는다 — 재입사도 있고 동명이인도 있다.
                    승인하는 사람이 알고 누르게만 한다.
                  */}
                  {r.formerEmployee && (
                    <span className="ml-1 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-bold text-red-600">
                      같은 이름의 퇴사자 있음
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {/*
                    카카오로 올라온 신청에는 아이디가 없다. 빈 자리를 두면 "정보가
                    덜 들어왔나" 싶으시니, 대신 어디 소속으로 들어왔는지를 적는다 —
                    대표님이 승인 여부를 가리실 때 실제로 보시는 게 그것이다.
                  */}
                  {r.loginId ? (
                    <span className="font-mono">{r.loginId}</span>
                  ) : (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
                      카카오
                    </span>
                  )}
                  {r.carviorCompany && ` · ${r.carviorCompany}`}
                  {r.phone && ` · ${r.phone}`}
                  {' · '}
                  {dayjs(r.createdAt).format('M/D HH:mm')} 신청
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  onClick={() => void review(r, 'reject')}
                  disabled={busyId === r.id}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                >
                  반려
                </button>
                <button
                  onClick={() => void review(r, 'approve')}
                  disabled={busyId === r.id}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {busyId === r.id ? '처리 중…' : '승인'}
                </button>
              </div>
            </div>

          </div>
        ))}
      </div>
    </section>
  );
}
