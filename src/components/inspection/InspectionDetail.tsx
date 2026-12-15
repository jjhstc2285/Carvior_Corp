import { useEffect } from 'react';
import { Check, FileText, MapPin, Phone, StickyNote, User, X } from 'lucide-react';
import type { Inspection } from './types';
import { STEPS, dateTimeParts, statusTone, stepIndex, won } from './types';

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
  onClose,
  onOpenReport,
}: {
  row: Inspection;
  onClose: () => void;
  onOpenReport: (row: Inspection) => void;
}) {
  // ESC 로 닫기 — 서랍은 닫는 길이 두 개 이상이어야 사람이 갇히지 않는다
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
            {row.assignedDriverName ? (
              <b className="text-slate-800">{row.assignedDriverName}</b>
            ) : (
              <span className="font-semibold text-amber-600">아직 배정 전입니다</span>
            )}
          </Row>

          <Row icon={<Phone size={14} />} label="접수 내용">
            <span className="block">신청 {row.dealerName || '-'} · {made.date} {made.time}</span>
            {row.contact && <span className="block text-slate-500">{row.contact}</span>}
            {row.mileage != null && <span className="block text-slate-500">주행 {row.mileage.toLocaleString('ko-KR')}km</span>}
          </Row>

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
