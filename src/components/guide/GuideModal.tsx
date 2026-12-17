import { useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, X } from 'lucide-react';
import type { Role } from '../../types';

/**
 * 이용 안내 — 이 프로그램을 처음 여는 분이 "이제 뭘 하나" 를 보는 자리.
 *
 * 왜 만들었나. 상사를 열어 드리면 대표님은 **직원이 0명이고 아무 자료도 없는 화면**을
 * 받으신다. 메뉴는 열몇 개가 보이는데 어디부터 손대야 하는지는 어디에도 안 적혀 있었다.
 * 그래서 대부분 전화로 물으셨고, 같은 설명을 상사마다 다시 했다.
 *
 * 역할에 따라 할 일이 다르다 — 직원분께 "직원 승인하세요" 를 보여 드리면 누를 것을
 * 찾다가 없어서 더 헷갈리신다. 그래서 들어온 역할의 칸을 먼저 편다.
 *
 * ⚠ createPortal 로 body 에 건다. TopBar 에 backdrop-blur 가 걸려 있어서, 그 안에서
 *   position:fixed 를 쓰면 머리글 띠 안쪽에 갇힌다(2026-12-16 에 실제로 그랬다).
 */

type TabKey = 'start' | 'staff' | 'inspection' | 'stuck';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'start', label: '첫 걸음' },
  { key: 'staff', label: '직원·권한' },
  { key: 'inspection', label: '검차 맡기기' },
  { key: 'stuck', label: '막히는 곳' },
];

export default function GuideModal({ role, onClose }: { role: Role; onClose: () => void }) {
  // 직원분은 "첫 걸음"(대표님 할 일)보다 자기가 쓰는 자리가 먼저다.
  const [tab, setTab] = useState<TabKey>(role === 'ADMIN' ? 'start' : 'inspection');
  const isAdmin = role === 'ADMIN';

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl sm:rounded-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <HelpCircle size={17} className="text-violet-600" />
            <h2 className="text-[15px] font-bold text-slate-800">이용 안내</h2>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X size={17} />
          </button>
        </div>

        <div className="flex shrink-0 gap-1 border-b border-slate-100 px-3 py-2">
          {TABS.map(t => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold transition ${
                tab === t.key ? 'bg-violet-50 text-violet-700' : 'text-slate-400 hover:bg-slate-50 hover:text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'start' && (
            <Section>
              {isAdmin ? (
                <>
                  <P>
                    상사가 열렸습니다. 처음 들어오시면 직원이 대표님 한 분뿐이고 자료도 비어 있습니다 —
                    아래 네 가지만 하시면 바로 쓰실 수 있습니다.
                  </P>
                  <Step n={1} title="비밀번호부터 바꾸기">
                    카비어가 지어 드린 첫 비밀번호는 통화·문자로 오간 값입니다. 오른쪽 위 내 이름 →
                    <B>비밀번호 변경</B>.
                  </Step>
                  <Step n={2} title="상사 간판 걸기">
                    내 이름 → <B>상사 설정</B>에서 상호·로고·홈 대문 사진을 바꾸실 수 있습니다.
                    직원분들 눈에 우리 회사 전산으로 보여야 합니다.
                  </Step>
                  <Step n={3} title="직원분들 가입받기">
                    직원분께 <B>biz.carvior.store</B> 주소와 <B>상사 이름</B>을 알려 주시면 각자
                    <B> 직원 회원가입</B>으로 신청합니다. 올라온 신청은 <B>출퇴근 관리</B> 화면
                    (관리자 대시보드)에서 승인하십니다.
                  </Step>
                  <Step n={4} title="검차 한 건 맡겨 보기">
                    왼쪽 <B>검차 관리</B>에서 차량번호와 주소만 넣으면 평가사가 차 있는 곳으로 갑니다.
                    프로그램은 무료고, 돈은 여기서만 받습니다.
                  </Step>
                </>
              ) : (
                <>
                  <P>이 프로그램에서 직원분이 매일 쓰시는 자리는 넷입니다.</P>
                  <Step n={1} title="출퇴근 찍기">
                    <B>출퇴근 관리</B> 맨 위 카드에서 출근·퇴근을 찍습니다. 빠뜨렸으면 같은 자리에서
                    정정을 신청하시면 관리자가 확인합니다.
                  </Step>
                  <Step n={2} title="업무 일지">오늘 한 일을 남기는 자리입니다.</Step>
                  <Step n={3} title="결재 올리기">
                    <B>결재 관리</B>에서 올리시면 대표님·사무장님께 갑니다.
                  </Step>
                  <Step n={4} title="검차 현황 보기">
                    <B>검차 관리</B>에서 맡긴 차가 어디까지 갔는지, 리포트가 올라왔는지 보실 수 있습니다.
                  </Step>
                </>
              )}
            </Section>
          )}

          {tab === 'staff' && (
            <Section>
              <P>
                들어오는 길은 둘입니다. <B>대표님</B>은 카비어가 계정을 만들어 드리고,
                <B> 직원·사무장님</B>은 각자 신청하신 뒤 대표님·사무장님이 승인합니다.
                자동으로 들어오는 길은 없습니다 — 상호는 손으로 적는 값이라, 남의 상호를
                적어 넣으면 그 상사 사람이 들어오게 됩니다.
              </P>
              <Step n={1} title="승인하는 자리">
                <B>출퇴근 관리</B>(관리자 대시보드) 안의 <B>가입 승인</B> 칸. 기다리는 신청이
                있을 때만 나타납니다 — 비어 있으면 자리를 차지하지 않습니다.
              </Step>
              <Step n={2} title="직급·권한">
                <B>직원 관리</B>에서 직급을 적습니다. 급여·정산 장부는 <B>대표·사무장·본부장</B>만
                보입니다.
              </Step>
              <Step n={3} title="차량 수정 권한">
                차 정보를 고치고 판매완료로 바꾸는 일은 <B>대표·사무장</B>이 기본으로 하시고,
                직원 한 분께 넘기실 수 있습니다 — 직원 관리의 <B>차량 수정</B> 칸.
                관리자로 올리지 마시고 이 권한만 주십시오. 관리자로 올리면 급여 장부까지 열립니다.
              </Step>
              <Step n={4} title="카카오로 들어오기">
                carvior.store 딜러 승인을 받으신 분이 같은 상사 소속이면 카카오 로그인만으로
                바로 들어오십니다. 가르는 열쇠는 <B>사업자등록번호</B>입니다.
              </Step>
            </Section>
          )}

          {tab === 'inspection' && (
            <Section>
              <P>
                상사가 검차에서 하시는 일은 넷뿐입니다 — <B>맡기고, 어떻게 되는지 보고,
                리포트 받고, 얼마 나왔나</B>. 전부 왼쪽 <B>검차 관리</B> 한 자리에 있습니다.
              </P>
              <Step n={1} title="맡기기">
                차량번호·주소·원하시는 시간만 넣으시면 됩니다. 추천 시간대가 안 맞으면
                <B> 시간 직접 적기</B>로 적으셔도 됩니다. 주소를 넣으면 그 지역에 활동 중인
                평가사가 몇 명인지 같이 보여 드립니다.
              </Step>
              <Step n={2} title="진행 보기">
                목록에서 줄을 누르시면 오른쪽에 서랍이 열립니다 — 어디까지 갔는지, 누가 가는지,
                지도에서 어디쯤인지. 평가사를 직접 고르실 수도 있습니다.
              </Step>
              <Step n={3} title="서류">
                명의이전 자동차등록증 보내기와 법정 성능점검기록부 보관이 같은 서랍에 있습니다.
              </Step>
              <Step n={4} title="돈">
                맨 위 <B>이번 달 청구액</B> 칸에서 보십니다. 세금계산서는 개설 때 적어 주신
                이메일로 갑니다. 프로그램 사용료는 없습니다.
              </Step>
              <Callout>
                딜러로 직접 넣으실 때는 <B>carvior.store/dealer-inspection</B> 으로 넣으셔야
                리포트가 차주가 아니라 <B>딜러에게</B> 옵니다.
              </Callout>
            </Section>
          )}

          {tab === 'stuck' && (
            <Section>
              <Q
                q="메뉴에 있어야 할 것이 안 보입니다"
                a="켜 드린 기능이 바뀌면 다시 로그인하셔야 메뉴가 바뀝니다. 그래도 없으면 카비어에 말씀해 주세요 — 상사마다 켜 둔 기능이 다릅니다."
              />
              <Q
                q="직원이 가입했다는데 명단에 없습니다"
                a="승인이 남았습니다. 출퇴근 관리(관리자 대시보드)의 가입 승인 칸을 봐 주세요. 그 칸은 기다리는 신청이 있을 때만 나타납니다."
              />
              <Q
                q="아이디를 만들려는데 이미 있다고 합니다"
                a="아이디는 카비어를 쓰는 모든 상사를 통틀어 하나뿐이어야 합니다. 상호를 앞에 붙이시면 겹치지 않습니다 — 예: ○○모터스의 김 과장이면 'ooo.kim'."
              />
              <Q
                q="첫 비밀번호를 못 받았습니다"
                a="다시 발급해 드립니다. 070-4138-2017 로 전화 주세요. 지난 값은 저장해 두지 않아서 다시 보여 드릴 수는 없습니다."
              />
              <Q
                q="카카오로 들어왔는데 소속이 안 붙습니다"
                a="carvior.store 딜러 신청 때 적으신 사업자등록번호와 상사 번호가 같아야 붙습니다. 한 자리만 달라도 안 붙으니 전화 주시면 맞춰 드립니다."
              />
              <Q
                q="검차 화면에 노란 띠가 떠 있습니다"
                a="그 상사의 검차 연동 열쇠가 아직 발급되지 않은 경우입니다. 카비어에 말씀해 주시면 바로 켜 드립니다."
              />
              <Callout>
                해결이 안 되면 바로 전화 주십시오 — <B>070-4138-2017</B>. 화면 이름과 하신 일을
                같이 말씀해 주시면 빨리 찾습니다.
              </Callout>
            </Section>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Section({ children }: { children: React.ReactNode }) {
  return <div className="space-y-3">{children}</div>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-[12.5px] leading-relaxed text-slate-500">{children}</p>;
}

function B({ children }: { children: React.ReactNode }) {
  return <b className="font-bold text-slate-700">{children}</b>;
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-100 text-[11px] font-bold text-violet-700">
        {n}
      </span>
      <div>
        <p className="text-[13px] font-bold text-slate-800">{title}</p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-500">{children}</p>
      </div>
    </div>
  );
}

function Q({ q, a }: { q: string; a: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3">
      <p className="text-[13px] font-bold text-slate-800">{q}</p>
      <p className="mt-1 text-[12.5px] leading-relaxed text-slate-500">{a}</p>
    </div>
  );
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-violet-100 bg-violet-50/60 px-3.5 py-3">
      <p className="text-[12.5px] leading-relaxed text-violet-800/90">{children}</p>
    </div>
  );
}
