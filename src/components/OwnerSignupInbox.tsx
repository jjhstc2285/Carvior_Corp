import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { Store, Phone, Copy, FileText, KeyRound, Loader2, X, ChevronDown } from 'lucide-react';
import { api, apiBlobUrl, ApiError } from '../lib/api';
import { alertSuccess, askYesNo } from '../lib/alert';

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
  /** 이 신청으로 열린 상사 번호. null 이면 아직 안 열었다 */
  tenantId: number | null;
  createdAt: string;
}

interface Opened {
  requestId: string;
  shopName: string;
  tenantId: number;
  code: string;
  loginId: string;
  /** null = 계정이 이미 있어서 비밀번호는 그대로 (중간에 끊겨 다시 누른 경우) */
  tempPassword: string | null;
}

/** 신규 상사에게 켜 주는 것 — server/src/tenants/tenant.const.ts 의 V1_MODULES 와 같아야 한다 */
const V1_LABELS = '출퇴근 · 업무일지 · 결재 · 상담 · 게시판 · 메시지 · 차량';

/**
 * 상사 개설 신청함.
 *
 * 여기 승인 버튼이 **실제로 상사를 연다** — 빈 DB 를 만들고, 표를 세우고, 대표님 계정까지
 * 넣는다. 전에는 버튼이 없었다. 상사 구분이 직원 명단에만 있어서 두 번째 상사를 열면
 * 출퇴근·정산·상담이 섞여 보였기 때문인데, 이제 상사마다 DB 가 갈려서 섞일 자리가 없다.
 *
 * ⚠ 누르면 수십 초 걸린다. 새 DB 에 마이그레이션 140개를 처음부터 도는 일이라 줄일 수가
 *   없다. 중간에 끊겨도 다시 누르면 그 상사를 **이어서** 마무리한다(두 개 생기지 않는다).
 */
export default function OwnerSignupInbox() {
  const [rows, setRows] = useState<OwnerSignupRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [form, setForm] = useState<{ id: string; code: string; loginId: string; name: string } | null>(null);
  const [opened, setOpened] = useState<Opened[]>([]);
  const [showDone, setShowDone] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const myReq = ++reqId.current;
    try {
      // 전부 받아 온다 — 승인이 중간에 끊겼을 때 비밀번호를 재발급하려면 처리된 신청에도
      // 손이 닿아야 한다. 대기 중인 것만 받으면 그 순간 목록에서 사라져 길이 끊긴다.
      const data = await api<OwnerSignupRequest[]>('/auth/owner-signups');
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

  const pending = useMemo(() => rows.filter(r => r.status === 'PENDING'), [rows]);
  const done = useMemo(() => rows.filter(r => r.status !== 'PENDING'), [rows]);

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

  /** 진짜로 상사를 연다. 돌아올 때까지 1~2분 걸릴 수 있다. */
  const approve = async (row: OwnerSignupRequest) => {
    if (!form || form.id !== row.id) return;
    const code = form.code.trim().toLowerCase();
    const loginId = form.loginId.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(code)) {
      setError('상사 코드는 영문 소문자·숫자·- 조합 2~40자여야 합니다.');
      return;
    }
    if (!/^[a-z0-9._-]{4,20}$/.test(loginId)) {
      setError('대표님 아이디는 영문 소문자·숫자·(._-) 조합 4~20자여야 합니다.');
      return;
    }

    setOpening(row.id);
    setError(null);
    try {
      const res = await api<{ tenantId: number; code: string; loginId: string; tempPassword: string | null }>(
        `/auth/owner-signups/${row.id}/approve`,
        { method: 'POST', body: { code, ownerLoginId: loginId, name: form.name.trim() || undefined } },
      );
      setOpened(prev => [{ requestId: row.id, shopName: row.shopName, ...res }, ...prev]);
      setForm(null);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '상사를 열지 못했습니다. 잠시 후 다시 눌러 보세요.');
    } finally {
      setOpening(null);
    }
  };

  const reject = async (row: OwnerSignupRequest) => {
    const yes = await askYesNo('이 신청을 반려할까요?', `${row.shopName} (${row.ownerName} 대표)`, '반려', '그만두기');
    if (!yes) return;
    try {
      await api(`/auth/owner-signups/${row.id}/reject`, { method: 'POST', body: {} });
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '반려하지 못했습니다.');
    }
  };

  /** 대표님이 임시 비밀번호를 못 받았을 때(승인이 중간에 끊긴 경우) 다시 발급한다. */
  const reissue = async (row: OwnerSignupRequest) => {
    const yes = await askYesNo(
      '임시 비밀번호를 다시 발급할까요?',
      `${row.shopName} 대표님의 지금 비밀번호는 더 이상 쓸 수 없게 됩니다.`,
      '재발급',
      '그만두기',
    );
    if (!yes) return;
    try {
      const res = await api<{ loginId: string; tempPassword: string }>(
        `/auth/owner-signups/${row.id}/reset-owner-password`,
        { method: 'POST', body: {} },
      );
      setOpened(prev => [
        { requestId: row.id, shopName: row.shopName, tenantId: row.tenantId ?? 0, code: '', ...res },
        ...prev.filter(o => o.requestId !== row.id),
      ]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '비밀번호를 재발급하지 못했습니다.');
    }
  };

  // 볼 것이 아무것도 없으면 자리를 차지하지 않는다 — 가입 승인함과 같은 규칙.
  if (pending.length === 0 && opened.length === 0 && done.length === 0 && !error) return null;

  const INPUT =
    'h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 outline-none ' +
    'placeholder:text-slate-300 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10';

  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
      <div className="mb-3 flex items-center gap-1.5">
        <Store size={15} className="text-emerald-700" />
        <h3 className="text-sm font-bold text-emerald-900">상사 개설 신청</h3>
        {pending.length > 0 && (
          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">{pending.length}</span>
        )}
      </div>

      {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500">{error}</p>}

      {/*
        방금 연 상사 — 임시 비밀번호는 **이 화면에서만** 볼 수 있다. 서버 어디에도 남기지
        않아서(해시만 저장) 새로고침하면 사라진다. 그래서 눈에 띄게 띄우고, 닫는 건 사람이
        한다. 못 받았으면 재발급이 있다.
      */}
      {opened.map(o => (
        <div key={o.requestId + o.loginId} className="mb-2 rounded-xl border-2 border-violet-300 bg-violet-50 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm font-bold text-violet-900">
                {o.shopName} 열렸습니다
                {o.tenantId > 0 && <span className="ml-1.5 text-xs font-normal text-violet-700">{o.tenantId}번 상사</span>}
              </p>
              <p className="mt-1 text-xs text-violet-800">
                아이디 <b className="font-mono text-sm">{o.loginId}</b>
                {o.tempPassword ? (
                  <>
                    {' · '}임시 비밀번호 <b className="font-mono text-sm">{o.tempPassword}</b>
                  </>
                ) : (
                  <span className="ml-1 text-violet-600">· 계정이 이미 있어 비밀번호는 그대로입니다</span>
                )}
              </p>
              <p className="mt-1.5 text-[11px] leading-relaxed text-violet-700">
                대표님께 전화로 알려 주세요. 이 비밀번호는 지금 화면에서만 보입니다 —
                닫으면 다시 볼 수 없고, 필요하면 아래 처리된 신청에서 재발급하면 됩니다.
                <br />
                켜 준 기능: {V1_LABELS} (무료) · 검차는 건당 과금
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {o.tempPassword && (
                <button
                  onClick={() => void navigator.clipboard.writeText(`아이디 ${o.loginId} / 비밀번호 ${o.tempPassword ?? ''}`).then(
                    () => alertSuccess('복사했습니다'),
                    () => undefined,
                  )}
                  className="flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700"
                >
                  <Copy size={13} /> 복사
                </button>
              )}
              <button
                onClick={() => setOpened(prev => prev.filter(x => x !== o))}
                className="rounded-lg p-1.5 text-violet-400 hover:bg-violet-100 hover:text-violet-600"
                aria-label="닫기"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </div>
      ))}

      <div className="space-y-2">
        {pending.map(r => (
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
                  className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100"
                >
                  <Phone size={13} />
                  전화
                </a>
                <button
                  onClick={() =>
                    setForm(form?.id === r.id ? null : { id: r.id, code: '', loginId: '', name: r.shopName })
                  }
                  className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <Store size={13} />
                  상사 열기
                </button>
              </div>
            </div>

            {form?.id === r.id && (
              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                <div className="grid gap-2 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-slate-500">상사 코드</span>
                    <input
                      value={form.code}
                      onChange={e => {
                        const code = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
                        // 아이디를 따로 안 건드렸으면 코드를 따라가게 둔다 — 대부분 같게 쓴다.
                        setForm(f => (f ? { ...f, code, loginId: f.loginId === f.code ? code : f.loginId } : f));
                        setError(null);
                      }}
                      placeholder="hanmi-motors"
                      className={`${INPUT} font-mono`}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-slate-500">대표님 아이디</span>
                    <input
                      value={form.loginId}
                      onChange={e => {
                        const v = e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, '');
                        setForm(f => (f ? { ...f, loginId: v } : f));
                        setError(null);
                      }}
                      placeholder="hanmi-motors"
                      className={`${INPUT} font-mono`}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11px] font-semibold text-slate-500">상호 (사이드바·서류)</span>
                    <input
                      value={form.name}
                      onChange={e => setForm(f => (f ? { ...f, name: e.target.value } : f))}
                      placeholder={r.shopName}
                      className={INPUT}
                    />
                  </label>
                </div>

                <p className="mt-2 text-[11px] leading-relaxed text-emerald-900/80">
                  코드는 <b>검차 발주사 코드와 같은 값</b>이어야 합니다 — 어긋나면 검차 주문이
                  “미등록 발주사”로 떨어집니다. 아이디는 <b>전 상사를 통틀어 하나뿐</b>이어야 합니다.
                  <br />
                  누르면 이 상사 전용 DB 를 만들고 표를 세웁니다 — <b>1~2분 걸립니다.</b> 중간에
                  끊겨도 다시 누르면 이어서 마무리합니다.
                </p>

                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    onClick={() => void approve(r)}
                    disabled={opening === r.id}
                    className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                  >
                    {opening === r.id ? <Loader2 size={13} className="animate-spin" /> : <Store size={13} />}
                    {opening === r.id ? '상사 만드는 중… 기다려 주세요' : '이대로 열기'}
                  </button>
                  <button
                    onClick={() => void reject(r)}
                    disabled={opening === r.id}
                    className="rounded-lg px-3 py-2 text-xs font-medium text-slate-400 hover:bg-slate-100 hover:text-red-500 disabled:opacity-60"
                  >
                    반려
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {done.length > 0 && (
        <div className="mt-3">
          <button
            onClick={() => setShowDone(v => !v)}
            className="flex items-center gap-1 text-[11px] font-semibold text-emerald-900/60 hover:text-emerald-900"
          >
            <ChevronDown size={12} className={showDone ? 'rotate-180 transition' : 'transition'} />
            처리된 신청 {done.length}건
          </button>
          {showDone && (
            <div className="mt-1.5 space-y-1">
              {done.map(r => (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white/70 px-2.5 py-1.5 text-xs text-slate-600"
                >
                  <span className="min-w-0 truncate">
                    {r.shopName}
                    <span className="ml-1 text-slate-400">{r.ownerName} 대표</span>
                    <span className={`ml-1.5 font-semibold ${r.status === 'APPROVED' ? 'text-emerald-600' : 'text-slate-400'}`}>
                      {r.status === 'APPROVED' ? `열림${r.tenantId ? ` (${r.tenantId}번)` : ''}` : '반려'}
                    </span>
                  </span>
                  {r.tenantId != null && (
                    <button
                      onClick={() => void reissue(r)}
                      className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-slate-500 hover:bg-slate-100"
                    >
                      <KeyRound size={12} />
                      비밀번호 재발급
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
