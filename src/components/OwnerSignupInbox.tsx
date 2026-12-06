import { useCallback, useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { Store, Phone, Copy, FileText } from 'lucide-react';
import { api, apiBlobUrl, ApiError } from '../lib/api';
import { alertSuccess } from '../lib/alert';

interface OwnerSignupRequest {
  id: string;
  shopName: string;
  ownerName: string;
  phone: string;
  bizNumber: string;
  taxEmail: string;
  /** 사업자등록증이 붙어 있는가. 파일 자체는 눌렀을 때 서버에서 받아 온다 */
  hasBizLicense: boolean;
  region: string;
  headcount: string;
  memo: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

/**
 * 상사 개설 신청함.
 *
 * ⚠ **승인 버튼이 없다. 일부러 없다.**
 *
 * 지금 여기서 상사를 열면 Tenant 2번이 생기는데, tenantId가 붙은 모델은 Employee
 * 하나뿐이고 나머지 56개(출퇴근·정산·상담·작업일지…)에는 상사 구분이 없다.
 * 두 번째 상사가 들어오는 순간 두 상사의 데이터가 서로 섞여 보인다
 * (server/prisma/schema.prisma 의 Tenant 주석 참고).
 *
 * 그래서 이 화면은 "신청이 왔다"를 알려주는 데까지만 한다. 여는 일은 전화로 한다 —
 * 어차피 상사 하나 여는 건 버튼 한 번으로 끝나는 일이 아니다(발주사 계정, 모듈 선택,
 * 직원 명단). 모델별 스코핑이 끝나면 그때 이 자리에 승인 버튼을 붙인다.
 */
export default function OwnerSignupInbox() {
  const [rows, setRows] = useState<OwnerSignupRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const myReq = ++reqId.current;
    try {
      const data = await api<OwnerSignupRequest[]>('/auth/owner-signups?status=PENDING');
      if (myReq !== reqId.current) return;
      setRows(Array.isArray(data) ? data : []);
      setError(null);
    } catch (e) {
      if (myReq !== reqId.current) return;
      setError(e instanceof ApiError ? e.message : '상사 개설 신청을 불러오지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * 사업자등록증 사본을 새 탭에서 연다.
   *
   * 주소를 직접 걸지 않는다 — 서버가 로그인을 보고 내용을 실어 보내는 자리라서,
   * 토큰을 실어 받아 온 뒤 이 탭에서만 사는 blob: 주소로 띄운다.
   */
  const openLicense = async (row: OwnerSignupRequest) => {
    try {
      const url = await apiBlobUrl(`/auth/owner-signups/${row.id}/license`);
      window.open(url, '_blank', 'noopener,noreferrer');
      // 탭이 다 읽을 틈을 준 뒤 놓아 준다. 바로 지우면 빈 탭이 뜬다.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '사업자등록증을 열지 못했습니다.');
    }
  };

  // 대기 중인 신청이 없으면 자리를 차지하지 않는다 — 가입 승인함과 같은 규칙.
  if (rows.length === 0 && !error) return null;

  const copy = async (row: OwnerSignupRequest) => {
    const text = [
      `상사: ${row.shopName}`,
      `대표: ${row.ownerName} (${row.phone})`,
      row.bizNumber && `사업자: ${row.bizNumber}`,
      row.region && `지역: ${row.region}`,
      row.headcount && `직원: ${row.headcount}`,
      row.taxEmail && `세금계산서: ${row.taxEmail}`,
      row.memo && `메모: ${row.memo}`,
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      void alertSuccess('복사했습니다', '메모장이나 메신저에 붙여넣으면 됩니다.');
    } catch {
      // 클립보드가 막힌 환경(비 HTTPS 등)에서는 조용히 넘어간다 — 화면에 값이 다 보인다.
    }
  };

  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
      <div className="mb-3 flex items-center gap-1.5">
        <Store size={15} className="text-emerald-700" />
        <h3 className="text-sm font-bold text-emerald-900">상사 개설 신청</h3>
        {rows.length > 0 && (
          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">{rows.length}</span>
        )}
      </div>

      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500">{error}</p>}

      <div className="space-y-2">
        {rows.map(r => (
          <div key={r.id} className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800">
                  {r.shopName}
                  <span className="ml-1.5 text-xs font-normal text-slate-500">{r.ownerName} 대표</span>
                  {r.region && (
                    <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                      {r.region}
                    </span>
                  )}
                  {r.headcount && (
                    <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                      {r.headcount}
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  <span className="font-mono">{r.phone}</span>
                  {r.bizNumber && ` · 사업자 ${r.bizNumber}`}
                  {r.taxEmail && ` · ${r.taxEmail}`}
                  {' · '}
                  {dayjs(r.createdAt).format('M/D HH:mm')} 신청
                </p>
                {r.memo && (
                  <p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                    {r.memo}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {r.hasBizLicense && (
                  <button
                    onClick={() => void openLicense(r)}
                    className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-violet-600 hover:bg-violet-50"
                  >
                    <FileText size={13} />
                    사업자등록증
                  </button>
                )}
                <button
                  onClick={() => void copy(r)}
                  className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100"
                >
                  <Copy size={13} />
                  복사
                </button>
                <a
                  href={`tel:${r.phone.replace(/[^0-9]/g, '')}`}
                  className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Phone size={13} />
                  전화
                </a>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/*
        승인 버튼이 없는 이유를 화면에 적어 둔다. 안 적으면 "버튼이 왜 없지"를
        매번 다시 알아내야 하고, 그러다 결국 누군가 버튼을 붙인다.
      */}
      <p className="mt-3 rounded-lg bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-emerald-900/70">
        여는 건 전화로 합니다. 지금은 상사 구분이 직원 명단에만 있어서, 두 번째 상사를
        시스템에서 바로 열면 두 상사의 출퇴근·정산·상담이 섞여 보입니다.
        데이터 분리가 끝나면 이 자리에 승인 버튼이 생깁니다.
      </p>
    </section>
  );
}
