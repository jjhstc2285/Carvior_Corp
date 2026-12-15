import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, FileImage, FileText, Loader2, MapPin, Phone, StickyNote, User, UserMinus, UserPlus, X } from 'lucide-react';
import type { Inspection, LocalInfo } from './types';
import { api, ApiError } from '../../lib/api';
import { STEPS, claimLabel, dateTimeParts, shortDateTime, statusTone, stepIndex, won } from './types';
import AssignDriverModal from './AssignDriverModal';
import RegistrationModal from './RegistrationModal';
import PerformanceDocRow from './PerformanceDocRow';
import ClaimModal from './ClaimModal';

/**
 * 검차 한 건을 펼쳐 보는 서랍.
 *
 * 표에 다 적으면 글자가 깨알이 되고, 새 화면으로 넘기면 목록 자리를 잃는다.
 * 오른쪽에서 밀고 들어오는 자리에 적는다 — 뒤에 목록이 그대로 보인다.
 *
 * 여기서 할 수 있는 일은 **보는 것뿐**이다. 평가사를 바꾸거나 시간을 옮기는 건
 * 카비어가 할 일이고, 상사가 직접 누르면 평가사 일정이 말없이 틀어진다.
 * 고쳐야 하면 카비어에 연락하는 길(전화 버튼)만 둔다.
 */
export default function InspectionDetail({
  row,
  role,
  readOnly = false,
  onClose,
  onOpenReport,
  onChanged,
}: {
  row: Inspection;
  role: 'EMPLOYEE' | 'ADMIN';
  /**
   * 남의 상사 건을 보고 있는가(카비어 전 상사 보기).
   *
   * 손을 쓰는 길을 전부 닫는다. 안 닫으면 배정·등록증이 **내 상사 열쇠로** 나가고,
   * 서류·클레임도 내 상사 DB 를 읽어서 남의 건에 빈칸이 뜬다.
   */
  readOnly?: boolean;
  onClose: () => void;
  onOpenReport: (row: Inspection) => void;
  /** 배정·등록증처럼 저쪽 자료를 바꾼 뒤 — 목록을 다시 받아 온다 */
  onChanged: () => void;
}) {
  const isAdmin = role === 'ADMIN' && !readOnly;
  const [assignOpen, setAssignOpen] = useState(false);
  const [regOpen, setRegOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);
  /** 배정 초기화 — 한 번 더 묻는다. 누르면 그 평가사 일정에서 이 건이 사라진다. */
  const [dropping, setDropping] = useState(false);
  const [dropBusy, setDropBusy] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  /** 끝났거나 취소된 건은 배정을 바꿀 수 없다 — 저쪽도 막는다 */
  const canAssign = isAdmin && row.status !== 'COMPLETED' && row.status !== 'CANCELLED';
  /*
    우리 쪽이 들고 있는 것 — 성능점검기록부와, 맡긴 직원.

    한 번에 받아 온다. 서랍을 열 때마다 두 번 물으면 느린 것이 눈에 보인다.
    실패해도 서랍은 그려져야 한다 — 카비어에서 온 내용이 대부분이다.
  */
  const [local, setLocal] = useState<LocalInfo>({ documents: [], orderedBy: null, claim: null });
  const [localLoading, setLocalLoading] = useState(true);

  const loadLocal = useCallback(async () => {
    // 남의 상사 건이면 묻지 않는다 — 물어 봐야 내 상사 DB 를 읽어서 빈칸만 나온다
    if (readOnly) {
      setLocal({ documents: [], orderedBy: null, claim: null });
      setLocalLoading(false);
      return;
    }
    setLocalLoading(true);
    try {
      setLocal(await api<LocalInfo>(`/carvior/inspections/${row.id}/local`));
    } catch {
      setLocal({ documents: [], orderedBy: null, claim: null });
    } finally {
      setLocalLoading(false);
    }
  }, [row.id, readOnly]);

  useEffect(() => { void loadLocal(); }, [loadLocal]);

  const perf = local.documents.find(d => d.kind === 'PERFORMANCE') ?? null;
  // ESC 로 닫기 — 서랍은 닫는 길이 두 개 이상이어야 사람이 갇히지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const unassign = async () => {
    setDropBusy(true);
    setDropError(null);
    try {
      await api(`/carvior/inspections/${row.id}/assign`, { method: 'DELETE' });
      setDropping(false);
      onChanged();
    } catch (e) {
      setDropError(e instanceof ApiError ? e.message : '떼지 못했습니다.');
    } finally {
      setDropBusy(false);
    }
  };

  const cancelled = row.status === 'CANCELLED';
  const at = stepIndex(row.status);
  const visit = dateTimeParts(row.preferredDateTime);
  const made = dateTimeParts(row.createdAt);

  return (
    <>
      <div className="fixed inset-0 z-40 bg-slate-900/20" onClick={onClose} />
      <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <p className="font-mono text-lg font-bold tracking-tight text-slate-900">{row.carNumber}</p>
            <p className="text-xs text-slate-500">{row.carModel || '차명 미입력'}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ring-1 ${statusTone(row.status)}`}>
              {row.statusLabel}
            </span>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {readOnly && (
            <p className="rounded-xl bg-indigo-50 px-4 py-2.5 text-[11px] leading-relaxed text-indigo-800">
              <b>{row.shopName ?? '다른 상사'}</b> 건입니다 — 보기만 됩니다.
              배정·등록증·서류는 그 상사에서 해야 합니다.
            </p>
          )}
          {/* 진행 단계 — 지금 어디쯤인지 한눈에. 취소된 건은 단계를 그리지 않는다. */}
          {cancelled ? (
            <p className="rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-500">
              취소된 건입니다{row.cancelledBySelf ? ' — 상사에서 취소하셨습니다.' : '.'} 다시 맡기시려면
              목록 위 <b>차 맡기기</b>로 새로 넣어 주세요.
            </p>
          ) : (
            <div>
              <ol className="flex items-center">
                {STEPS.map((s, i) => (
                  <li key={s.key} className="flex flex-1 items-center last:flex-none">
                    <div className="flex flex-col items-center gap-1">
                      <span
                        className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${
                          i <= at ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-400'
                        }`}
                      >
                        {i < at ? <Check size={13} /> : i + 1}
                      </span>
                      <span className={`whitespace-nowrap text-[10px] font-semibold ${i <= at ? 'text-indigo-700' : 'text-slate-400'}`}>
                        {s.label}
                      </span>
                    </div>
                    {i < STEPS.length - 1 && (
                      <span className={`mx-1 mb-4 h-0.5 flex-1 ${i < at ? 'bg-indigo-500' : 'bg-slate-200'}`} />
                    )}
                  </li>
                ))}
              </ol>
              <p className="mt-2 rounded-lg bg-indigo-50/70 px-3 py-2 text-[11px] font-medium text-indigo-800">
                {STEPS[at].hint}
              </p>
            </div>
          )}

          <Row icon={<MapPin size={14} />} label="방문 장소">
            {row.address ? (
              <>
                <span className="block">{row.address}</span>
                {row.detailAddress && <span className="block text-slate-500">{row.detailAddress}</span>}
              </>
            ) : (
              <span className="text-slate-400">주소가 넘어오지 않았습니다</span>
            )}
          </Row>

          <Row icon={<span className="text-[13px]">🗓</span>} label="방문 예정">
            {visit.date === '-' ? (
              <span className="text-slate-400">-</span>
            ) : (
              <>
                <b className="text-slate-800">{visit.date}</b>
                {visit.time && <span className="ml-1.5 text-slate-600">{visit.time}</span>}
              </>
            )}
          </Row>

          <Row icon={<User size={14} />} label="평가사">
            <span className="flex flex-wrap items-center gap-2">
              {row.assignedDriverName ? (
                <b className="text-slate-800">{row.assignedDriverName}</b>
              ) : (
                <span className="font-semibold text-amber-600">아직 배정 전입니다</span>
              )}
              {canAssign && (
                <button
                  onClick={() => setAssignOpen(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-indigo-500"
                >
                  <UserPlus size={11} /> {row.assignedDriverName ? '바꾸기' : '배정하기'}
                </button>
              )}
              {/*
                배정 초기화.

                바꾸기만 있으면, 담당 지역에 고를 사람이 없거나 다 쉬는 중일 때 잘못 붙은
                평가사를 떼지도 못한 채 그 사람이 오기를 기다리게 된다. 떼는 것과 붙이는
                것은 따로여야 한다.
              */}
              {canAssign && row.assignedDriverName && (
                <button
                  onClick={() => { setDropping(true); setDropError(null); }}
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-500 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200"
                >
                  <UserMinus size={11} /> 배정 초기화
                </button>
              )}
            </span>
            {dropError && (
              <span className="mt-1.5 block rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700">
                {dropError}
              </span>
            )}
            {dropping && (
              <span className="mt-2 block rounded-xl bg-slate-50 p-3">
                <span className="block text-[11px] font-bold text-slate-700">
                  {row.assignedDriverName} 평가사를 떼고 배정 대기로 돌릴까요?
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-slate-500">
                  그분 일정에서 이 건이 사라집니다. 자동으로 다른 분이 붙지는 않습니다 —
                  <b className="text-slate-700"> 배정하기</b>로 직접 고르시거나, 카비어가 배정할 때까지 기다리시면 됩니다.
                </span>
                <span className="mt-2 flex gap-1.5">
                  <button
                    onClick={() => void unassign()}
                    disabled={dropBusy}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-rose-600 py-2 text-[11px] font-bold text-white hover:bg-rose-500 disabled:opacity-40"
                  >
                    {dropBusy && <Loader2 size={12} className="animate-spin" />}
                    떼기
                  </button>
                  <button
                    onClick={() => setDropping(false)}
                    disabled={dropBusy}
                    className="rounded-lg bg-white px-3 py-2 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200 disabled:opacity-40"
                  >
                    그만두기
                  </button>
                </span>
              </span>
            )}
          </Row>

          {/*
            명의이전 등록증.

            매입한 차의 명의가 상사로 넘어오면 그 등록증을 딜러와 차주에게 보내 줘야 한다.
            전에는 상사가 카비어에 사진을 넘기고 카비어가 대신 보냈다.
          */}
          <Row icon={<FileImage size={14} />} label="명의이전 등록증">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {row.transferredRegistrationUrl ? (
                <a
                  href={row.transferredRegistrationUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-indigo-600 hover:underline"
                >
                  올린 사진 보기
                </a>
              ) : (
                <span className="text-slate-400">아직 올리지 않았습니다</span>
              )}
              {isAdmin && (
                <button
                  onClick={() => setRegOpen(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-400"
                >
                  {row.transferredRegistrationUrl ? '보내기 · 바꾸기' : '올리고 보내기'}
                </button>
              )}
              <span className="block w-full text-[11px] text-slate-400">
                {row.registrationSentToDealerAt
                  ? `딜러 ${shortDateTime(row.registrationSentToDealerAt)} 보냄`
                  : '딜러 미발송'}
                {' · '}
                {row.registrationSentToCustomerAt
                  ? `차주 ${shortDateTime(row.registrationSentToCustomerAt)} 보냄`
                  : '차주 미발송'}
              </span>
            </span>
          </Row>

          <Row icon={<Phone size={14} />} label="접수 내용">
            {/*
              맡긴 사람. 우리 쪽에 적어 둔 직원이 있으면 그 사람(직급까지)을 보여 주고,
              없으면 카비어가 들고 있는 글자를 그대로 쓴다 — 비즈를 거치지 않고
              카비어에서 바로 접수한 건도 있다.
            */}
            <span className="block">
              신청{' '}
              {local.orderedBy ? (
                <b className="text-slate-800">
                  {local.orderedBy.name}
                  {local.orderedBy.position ? ' ' + local.orderedBy.position : ''}
                  {local.orderedBy.department ? ' · ' + local.orderedBy.department : ''}
                </b>
              ) : (
                row.dealerName || '-'
              )}
              {' · '}{made.date} {made.time}
            </span>
            {row.contact && <span className="block text-slate-500">{row.contact}</span>}
            {row.mileage != null && <span className="block text-slate-500">주행 {row.mileage.toLocaleString('ko-KR')}km</span>}
          </Row>

          {/* 법정 성능점검기록부 — 상사 자료라 우리 쪽에 보관한다 */}
          <PerformanceDocRow
            row={row}
            doc={perf}
            loading={localLoading}
            isAdmin={isAdmin}
            onReload={() => void loadLocal()}
          />

          {row.additionalMemo && (
            <Row icon={<StickyNote size={14} />} label="남기신 메모">
              <span className="whitespace-pre-wrap">{row.additionalMemo}</span>
            </Row>
          )}

          {row.billingAmount != null && (
            <Row icon={<span className="text-[13px]">₩</span>} label="청구 금액">
              <b className="text-slate-800">{won(row.billingAmount)}</b>
              <span className="ml-1 text-[11px] text-slate-400">VAT 포함</span>
            </Row>
          )}

          {/*
            문제 제기.

            전에는 과진단 얘기가 전화와 단톡방에만 남았다. 같은 평가사에게 같은 일이
            반복돼도 꺼낼 숫자가 없어서 "저 사람 좀 그런 것 같다" 가 전부였다.
            여기 적힌 것은 **우리 기록**이지 카비어로 바로 가는 이의제기가 아니다 —
            그 말을 화면에 안 적으면 아무도 안 쓴다.
          */}
          {(local.claim || isAdmin) && (
            <Row icon={<AlertTriangle size={14} />} label="이 검차, 문제가 있었나요">
              {local.claim ? (
                <span className="block">
                  <b className="text-rose-600">{claimLabel(local.claim.kind)}</b>
                  <span className="ml-1.5 whitespace-pre-wrap text-slate-600">{local.claim.note}</span>
                  <span className="mt-0.5 block text-[11px] text-slate-400">
                    {local.claim.createdBy
                      ? `${local.claim.createdBy.name}${local.claim.createdBy.position ? ' ' + local.claim.createdBy.position : ''} · `
                      : ''}
                    {shortDateTime(local.claim.createdAt)} 적음 · 우리 상사 기록입니다
                  </span>
                </span>
              ) : (
                <span className="block text-slate-400">아직 적어 두신 것이 없습니다.</span>
              )}
              {isAdmin && (
                <button
                  onClick={() => setClaimOpen(true)}
                  className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-600 ring-1 ring-slate-200 hover:text-rose-600 hover:ring-rose-200"
                >
                  {local.claim ? '고쳐 적기' : '문제 적어 두기'}
                </button>
              )}
            </Row>
          )}
        </div>

        <footer className="border-t border-slate-100 px-5 py-4">
          {row.reportUrl ? (
            <button
              onClick={() => onOpenReport(row)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-3 text-sm font-bold text-white hover:bg-indigo-500"
            >
              <FileText size={16} /> 진단 리포트 보기
            </button>
          ) : (
            <p className="rounded-xl bg-slate-50 py-3 text-center text-xs text-slate-500">
              진단이 끝나면 리포트가 여기에 올라옵니다.
            </p>
          )}
        </footer>
      </aside>

      {assignOpen && (
        <AssignDriverModal row={row} onClose={() => setAssignOpen(false)} onAssigned={onChanged} />
      )}
      {regOpen && (
        <RegistrationModal row={row} onClose={() => setRegOpen(false)} onDone={onChanged} />
      )}
      {claimOpen && (
        <ClaimModal
          row={row}
          claim={local.claim ?? null}
          onClose={() => setClaimOpen(false)}
          onDone={() => void loadLocal()}
        />
      )}
    </>
  );
}

/** 아이콘 + 이름 + 내용 한 줄. 서랍 안 줄들이 다 같은 모양이어야 눈이 덜 피곤하다. */
function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
        {icon}
      </span>
      <div className="min-w-0 text-xs">
        <p className="mb-0.5 text-[11px] font-semibold text-slate-400">{label}</p>
        <div className="text-slate-700">{children}</div>
      </div>
    </div>
  );
}
