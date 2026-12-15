import dayjs from 'dayjs';
import { useAuth } from '../authStore';
import ApprovalInbox from './ApprovalInbox';
import SignupApprovals from './SignupApprovals';
import OwnerSignupInbox from './OwnerSignupInbox';
import AttendanceRequestInbox from './AttendanceRequestInbox';
import ClockCard from './ClockCard';
import StatusBar from './StatusBar';
import SettlementApprovalInbox from './settlement/SettlementApprovalInbox';
import MonthlyDashboard from './MonthlyDashboard';
import TelegramTestCard from './TelegramTestCard';
import EmployeeSettings from './EmployeeSettings';

export default function AdminView() {
  /*
    상사 개설 신청함은 카비어 운영자만 본다.

    전에는 모든 관리자에게 보였다. 상사가 하나뿐일 때는 그게 곧 카비어였지만,
    상사가 늘면 2번 상사 대표님 화면에도 남의 사업자등록증 목록이 뜬다.
    서버가 거절하니 열리진 않지만, 보이는 것 자체가 "저게 뭔가"를 만든다.
  */
  const { user } = useAuth();
  const isOperator = user?.platformOperator === true;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-xl font-bold text-slate-900">관리자 대시보드</h1>
        <p className="mt-1 text-sm text-slate-500">{dayjs().format('YYYY년 M월 D일 (ddd)')} 기준</p>
      </div>

      <div className="space-y-6">
        {/*
          관리자도 자기 출퇴근은 직접 찍는다.

          이 화면에는 찍는 자리가 없어서 관리자·사무장만 출퇴근을 못 찍고 있었다 —
          직원 화면과 같은 카드를 같은 자리에 둔다.
        */}
        <ClockCard />
        {/* 오늘 누가 무엇을 하는지 — 승인함보다 먼저 보는 값이다 */}
        <StatusBar />
        {/* 결재를 기다리는 정산 — 찾으러 들어가야 하는 결재는 밀린다 */}
        <SettlementApprovalInbox />
        <AttendanceRequestInbox />
        {/* 가입 승인은 대기 건이 있을 때만 나타난다 — 없으면 자리를 차지하지 않는다 */}
        {/* 상사 개설 신청 — 카비어 운영자만. 상사 대표님에게는 남의 신청서다. */}
        {isOperator && <OwnerSignupInbox />}
        <SignupApprovals />
        <ApprovalInbox />
        {/* 공지가 안 오면 여기서 한 줄 보내 본다 — 실패는 로그에만 남아 한참 뒤에야 안다 */}
        {/* 나간 기록은 왼쪽 메뉴 '텔레그램 기록'에 있다 — 여기서는 연결만 본다 */}
        <TelegramTestCard />
        <EmployeeSettings />
        <MonthlyDashboard />
      </div>
    </div>
  );
}
