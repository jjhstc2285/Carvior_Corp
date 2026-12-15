import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CalendarClock,
  Car,
  ChevronDown,
  Contact,
  HeartHandshake,
  Home,
  House,
  Landmark,
  Handshake,
  LayoutGrid,
  Megaphone,
  Megaphone as Notice,
  Users,
  MessageSquare,
  MessageSquareText,
  NotebookPen,
  ParkingSquare,
  ReceiptText,
  ScanSearch,
  Search,
  Activity,
  ShoppingCart,
  Sparkles,
  Stamp,
  Wallet,
  X,
} from 'lucide-react';
import type { ModuleKey } from '../modules';
import { useEscClose } from '../lib/useEscClose';
import { useShopLogo, useShopName } from '../lib/shopName';

interface Props {
  active: ModuleKey;
  onChange: (m: ModuleKey) => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
  /** 메시지 메뉴에 붙는 안 읽은 개수 */
  chatUnread?: number;
  /** 이 사람이 볼 수 없는 메뉴는 아예 안 그린다 */
  canSeeLedger: boolean;
  /** 대표인가 — 부동산 메뉴를 가린다. 사무장 한 분도 여기 든다 */
  isCeo?: boolean;
  /** 대표 한 분만 — 모니터링은 상사 전체 수지가 한 줄로 보인다 */
  isOwner?: boolean;
  /** 인건비를 볼 수 있는 계정인가 — 서버가 정해 준 값 */
  canSeePayroll?: boolean;
  /** 관리 시트를 볼 수 있는가 — 대표와 관리팀 */
  /** 관리자인가 — 경조사비 관리는 여기까지만 연다 */
  isAdmin?: boolean;
  /**
   * 이 상사가 켜 둔 모듈. 로그인 응답의 tenant.modules 를 그대로 넘긴다.
   *
   * 1번 상사는 22개를 다 쓰지만, 카비어가 신규 상사에게 주는 v1은 사람·일정·소통
   * 8개뿐이다. 코드에 상사 이름을 박지 않으려고 서버가 내려준 목록으로 가른다.
   *
   * 넘기지 않으면(아직 토큰에 상사 정보가 없는 옛 세션) 전부 보여준다.
   */
  modules?: string[];
}

/**
 * 메뉴를 갈래로 묶는다.
 *
 * 열일곱 개가 한 줄로 늘어서 있으면 어느 게 어디 있는지 외워야 찾는다. 매일 쓰는 사람은
 * 외우지만, 가끔 쓰는 메뉴는 늘 위에서부터 훑게 된다.
 *
 * 묶는 기준은 '누가 쓰는가'가 아니라 '무슨 일인가'다. 사람 기준으로 묶으면 겸하는 사람이
 * 두 군데를 봐야 한다.
 *
 * 전에는 매입 관리가 '영업 · 차량'에, 경조사비가 '자산 · 시설'에 있었다. 매입은 차를
 * 사는 일이라 돈이 나가는 쪽이고, 경조사비는 사람에게 나가는 돈이다 — 둘 다 있던 자리와
 * 하는 일이 달랐다. 돈이 어디로 흐르는지로 다시 갈랐다.
 *
 * 갈래 이름은 짧게 둔다. 이름이 길면 그걸 읽느라 정작 메뉴를 못 본다.
 */
const NAV_GROUPS: {
  title: string;
  icon: typeof CalendarClock;
  items: { key: ModuleKey; label: string; icon: typeof CalendarClock }[];
}[] = [
  {
    title: '인사 · 급여',
    icon: Users,
    items: [
      { key: 'attendance', label: '출퇴근 관리', icon: CalendarClock },
      { key: 'workLog', label: '업무 일지', icon: NotebookPen },
      { key: 'payroll', label: '인건비', icon: Wallet },
      // 사람에게 나가는 돈이다 — 자산·시설이 아니라 여기가 맞다
      { key: 'condolence', label: '경조사비 관리', icon: HeartHandshake },
    ],
  },
  {
    title: '영업 · 고객',
    icon: Handshake,
    items: [
      { key: 'consultation', label: '상담 관리', icon: MessageSquareText },
      { key: 'vendor', label: '거래처 관리', icon: Contact },
      { key: 'ad', label: '광고 관리', icon: Megaphone },
    ],
  },
  {
    title: '차량 · 시설',
    icon: Car,
    items: [
      { key: 'vehicle', label: '차량 관리', icon: Car },
      // ⚠ 검차는 여기 넣지 않는다 — 갈래 밖 윗자리에 따로 있다(아래 렌더 참고).
      { key: 'parking', label: '주차장 관리', icon: ParkingSquare },
      { key: 'property', label: '부동산 정보', icon: Home },
      { key: 'cleaning', label: '청소 관리', icon: Sparkles },
    ],
  },
  {
    title: '구매 · 재무',
    icon: Wallet,
    items: [
      // 차를 사는 일이다 — 돈이 나가는 쪽에 둔다
      { key: 'purchaseIntake', label: '매입 관리', icon: ShoppingCart },
      { key: 'settlement', label: '정산 관리', icon: ReceiptText },
      { key: 'approval', label: '결재 관리', icon: Stamp },
      // '(제시)'를 뗀다 — 메뉴에 붙은 사족이라 읽는 데 품만 든다
      { key: 'stockFinance', label: '재고 금융', icon: Landmark },
    ],
  },
  {
    title: '기타 · 지원',
    icon: LayoutGrid,
    items: [
      // 전 직원이 본다 — 권한으로 가리지 않는다
      { key: 'notice', label: '사내 게시판', icon: Notice },
      { key: 'dealerFee', label: '상조회비 관리', icon: Building2 },
      { key: 'chat', label: '메시지', icon: MessageSquare },
      // 상사에 달마다 얼마가 들어오고 나가는가 — 대표만 본다
      { key: 'monitoring', label: '상사 모니터링', icon: Activity },
    ],
  },
];

export default function Sidebar({
  active,
  onChange,
  mobileOpen,
  onMobileClose,
  chatUnread = 0,
  canSeeLedger,
  isCeo = false,
  canSeePayroll = false,
  isAdmin = false,
  isOwner = false,
  modules,
}: Props) {
  const shopName = useShopName('카비어 비즈');
  const logoUrl = useShopLogo();
  const [query, setQuery] = useState('');

  /*
    볼 수 없는 메뉴는 아예 안 그린다. 거르고 나서 빈 갈래는 제목까지 지운다 —
    아무것도 없는 제목만 남으면 뭔가 고장 난 것처럼 보인다.

    두 가지가 겹쳐 있다.
      ① 상사가 켜 둔 모듈인지 — 상사마다 다르다(modules)
      ② 그 상사 안에서 이 사람이 볼 수 있는지 — 직급·권한으로 가른다(아래 조건들)
    ①이 먼저다. 안 켜 둔 모듈은 누가 봐도 안 보여야 한다.
  */
  const canSee = (key: ModuleKey) =>
    // 상사가 안 켜 둔 모듈. modules를 안 넘기면(옛 세션) 전부 보여준다 —
    // 로그인만 해 뒀던 사람의 메뉴가 갑자기 비어 버리면 고장으로 받아들인다.
    (!modules || modules.includes(key)) &&
    // 상조회비는 사무장과 관리자만 본다
    (key !== 'dealerFee' || canSeeLedger) &&
    // 부동산은 대표만 — 메뉴에서부터 안 보인다
    (key !== 'property' || isCeo) &&
    // 인건비도 마찬가지다. 누가 얼마 받는지는 메뉴에 있는 것만으로도 말이 나온다
    (key !== 'payroll' || canSeePayroll) &&
    /*
      거래처와 경조사비도 장부 쪽이다.

      거래처는 단가와 결제 조건이 적혀 있고, 경조사비는 누구에게 얼마가 나갔는지가
      남는다 — 둘 다 일하는 데 필요해서 보는 값이 아니라 챙기는 사람이 보는 값이다.
    */
    (key !== 'vendor' || canSeeLedger) &&
    /*
      경조사비는 관리자만.

      누구에게 얼마를 냈는지가 이름과 함께 줄줄이 적힌 장부다 — 사무장·본부장까지
      열어 두면 "저 집엔 얼마 냈더라"가 사내에서 오간다. 번호까지 걸어 두지만,
      메뉴에서부터 안 보이는 쪽이 먼저다.
    */
    (key !== 'condolence' || isAdmin) &&
    // 상사 전체 수지가 한 줄로 보인다 — 대표만
    (key !== 'monitoring' || isOwner);

  /*
    이름으로 찾는다.

    갈래로 묶어도 열일곱 개는 눈으로 훑어야 한다. 어디 있는지 아는 사람에게는 묶음이
    길이고, 이름만 아는 사람에게는 검색이 길이다 — 둘 다 열어 둔다.

    찾는 동안에는 갈래 제목을 안 그린다. 한 갈래에 한 줄씩 남으면 제목이 결과보다 많아진다.
  */
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    /*
      홈은 갈래 위에 따로 있다. 갈래에도 넣어 두었더니 메뉴에 홈이 두 번 떴다.
      찾을 때만 결과에 끼워 넣는다 — 이름으로 찾는 사람도 있다.
    */
    const home =
      q && '홈'.includes(q)
        ? [{ title: '', icon: House, items: [{ key: 'home' as ModuleKey, label: '홈', icon: House }] }]
        : [];
    /*
      검차도 갈래 밖에 있다 — 홈과 같은 이유로 검색 결과에는 끼워 넣는다.
      이름으로 찾는 사람에게 "없는 메뉴" 로 보이면 안 된다.
    */
    const inspection =
      q && '검차 관리'.includes(q) && canSee('inspection')
        ? [{ title: '', icon: ScanSearch, items: [{ key: 'inspection' as ModuleKey, label: '검차 관리', icon: ScanSearch }] }]
        : [];
    return [...home, ...inspection, ...NAV_GROUPS].map(g => ({
      ...g,
      items: g.items.filter(i => canSee(i.key) && (!q || i.label.toLowerCase().includes(q))),
    })).filter(g => g.items.length > 0);
  }, [query, canSeeLedger, isCeo, canSeePayroll, isAdmin]);

  /* 휴대폰에서 펼친 메뉴도 ESC 로 닫는다 — 열려 있을 때만 듣는다 */
  useEscClose(onMobileClose, mobileOpen);

  const searching = query.trim().length > 0;

  /*
    대분류만 띄우고, 누른 갈래만 편다.

    열일곱 개가 한 번에 늘어서 있으면 화면을 다 먹고, 아래쪽 메뉴는 굴려야 보인다.
    갈래 다섯만 두면 한눈에 들어오고, 볼 곳만 펴서 본다.

    한 번에 하나만 편다. 둘 셋 열어 두면 결국 다 펴 둔 것과 같아진다.

    지금 보고 있는 화면이 든 갈래는 저절로 펴 둔다 — 들어와서 "내가 어디에 있지"부터
    찾게 하면 안 된다.
  */
  const groupOf = (key: ModuleKey) => NAV_GROUPS.find(g => g.items.some(i => i.key === key))?.title ?? null;
  const [open, setOpen] = useState<string | null>(() => groupOf(active));

  // 다른 화면으로 건너가면(홈의 바로가기 같은 길) 그 갈래를 펴 준다
  useEffect(() => {
    const next = groupOf(active);
    if (next) setOpen(next);
  }, [active]);

  const go = (key: ModuleKey) => {
    onChange(key);
    onMobileClose();
    // 찾아 들어가면 검색어는 지운다 — 남겨 두면 다음에 열 때 메뉴가 몇 개만 보인다
    setQuery('');
  };

  const content = (
    <>
      <div className="flex items-center justify-between px-4 py-4">
        <div className="flex items-center gap-2">
          {/*
            상사 간판.

            올린 로고가 있으면 그것을, 없으면 카비어 마크를 쓴다. 상호 아래에 제품
            이름("CARVIOR BIZ")을 박지 않는 이유 — 상사 직원 눈에는 자기 회사 전산으로
            보여야 하고, 사장님이 거래처 앞에서 화면을 펼칠 수 있어야 한다.
            (카비어 마크는 public/ 에 두고 경로로 부른다 — 번들에 안 섞여서 따로 캐시된다)
          */}
          <img
            src={logoUrl || '/carvior-mark.svg'}
            alt=""
            className="h-8 w-8 rounded-lg object-contain"
            onError={e => { (e.currentTarget as HTMLImageElement).src = '/carvior-mark.svg'; }}
          />
          <div className="leading-tight">
            {/* 회사 이름은 박아 두지 않는다 — 들어온 상사 이름으로 불려야 한다 */}
            <span className="block text-[15px] font-bold text-slate-800">{shopName}</span>
          </div>
        </div>
        <button onClick={onMobileClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 md:hidden">
          <X size={18} />
        </button>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              // 한 개만 남았으면 엔터로 바로 들어간다 — 치고 나서 또 눌러야 하면 손이 두 번 간다
              if (e.key !== 'Enter') return;
              const only = groups.flatMap(g => g.items);
              if (only.length === 1) go(only[0].key);
            }}
            placeholder="메뉴 검색"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-sm outline-none placeholder:text-slate-400 focus:border-indigo-400 focus:bg-white"
          />
          {searching && (
            <button
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* 메뉴가 길어 화면을 넘길 수 있다 — 넘치면 이 안에서만 구른다 */}
      <nav className="flex-1 overflow-y-auto px-3 pb-4">
        {/*
          홈은 갈래에 안 넣는다.

          어디에 넣어도 그 갈래의 일처럼 보인다 — 홈은 일이 아니라 들어오는 문이다.
          찾는 동안에는 안 그린다. 검색 결과에 늘 끼어 있으면 결과를 가린다.
        */}
        {!searching && (
          <button
            onClick={() => go('home')}
            className={`mb-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
              active === 'home'
                ? 'bg-indigo-600 font-semibold text-white'
                : 'font-medium text-slate-600 hover:bg-slate-50'
            }`}
          >
            <House size={16} className={active === 'home' ? 'text-white' : 'text-slate-400'} />
            홈
          </button>
        )}

        {/*
          검차도 갈래에 안 넣는다.

          전에는 '차량 · 시설' 안 두 번째 줄이었다. 갈래는 접혀 있으니 두 번 눌러야
          닿았고, 그 사이에 주차장·청소와 같은 무게로 보였다. 이건 상사가 우리에게
          **돈을 쓰는 자리**다 — 관리 기능은 공짜로 주고 여기서 받는다. 들어오자마자
          보여야 한다.

          테두리를 둘러 윗자리 두 줄(홈·검차)을 아래 갈래들과 눈으로 갈라 둔다.
        */}
        {!searching && canSee('inspection') && (
          <button
            onClick={() => go('inspection')}
            className={`mb-3 flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors ${
              active === 'inspection'
                ? 'border-indigo-600 bg-indigo-600 font-semibold text-white'
                : 'border-indigo-200 bg-indigo-50/60 font-semibold text-indigo-700 hover:bg-indigo-50'
            }`}
          >
            <ScanSearch size={16} className={active === 'inspection' ? 'text-white' : 'text-indigo-500'} />
            검차 관리
            <span
              className={`ml-auto text-[10px] font-bold ${
                active === 'inspection' ? 'text-indigo-100' : 'text-indigo-400'
              }`}
            >
              평가사 출장
            </span>
          </button>
        )}
        {searching && groups.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-slate-400">찾는 메뉴가 없습니다.</p>
        )}
        {groups.map(group => {
          const GroupIcon = group.icon;
          // 찾는 동안에는 다 편다. 결과를 접어 두면 찾은 보람이 없다
          const shown = searching || open === group.title;
          const hasActive = group.items.some(i => i.key === active);
          return (
          <div key={group.title} className="mb-1.5 last:mb-0">
            {/* 찾는 동안에는 갈래 제목을 안 그린다 — 한 줄씩 남으면 제목이 결과보다 많아진다 */}
            {!searching && (
              <button
                onClick={() => setOpen(v => (v === group.title ? null : group.title))}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                  hasActive ? 'font-bold text-indigo-700' : 'font-semibold text-slate-700 hover:bg-slate-50'
                }`}
              >
                <GroupIcon size={16} className={hasActive ? 'text-indigo-600' : 'text-slate-400'} />
                {group.title}
                {/* 접힌 갈래 안에 지금 보는 화면이 있으면 점을 찍는다 — 어디 있는지 알 수 있다 */}
                {!shown && hasActive && <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />}
                <ChevronDown
                  size={14}
                  className={`ml-auto text-slate-300 transition-transform ${shown ? 'rotate-180' : ''}`}
                />
              </button>
            )}
            <div className={`space-y-0.5 ${searching ? '' : 'pl-3'} ${shown ? 'mt-0.5 mb-2' : 'hidden'}`}>
              {group.items.map(item => {
                const Icon = item.icon;
                const isActive = active === item.key;
                return (
                  <button
                    key={item.key}
                    onClick={() => go(item.key)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                      isActive
                        ? 'bg-indigo-50 font-semibold text-indigo-700'
                        : 'font-medium text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon size={16} className={isActive ? 'text-indigo-600' : 'text-slate-400'} />
                    {item.label}
                    {item.key === 'chat' && chatUnread > 0 && (
                      <span className="ml-auto inline-flex min-w-4 justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">
                        {chatUnread > 99 ? '99+' : chatUnread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          );
        })}
      </nav>

      {/* 계정 정보/로그아웃은 상단 네비게이션 바(UserMenu)로 옮김 */}
    </>
  );

  return (
    <>
      {/* 데스크탑: 고정 사이드바 */}
      {/*
        화면에 붙여 둔다.

        본문과 같이 흘러 내려가고 있었다. 주차 배치도처럼 줄이 긴 화면에서는 아래로
        내려갈수록 메뉴가 위로 사라져서, 다른 화면으로 가려면 꼭대기까지 되올라가야 했다.

        메뉴 자체가 길어지면(열일곱 갈래를 다 펴면) 그 안에서 구른다 — 바깥이 아니라.
      */}
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        {content}
      </aside>

      {/* 모바일: 오버레이 드로어 */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={onMobileClose} />
          <aside className="absolute inset-y-0 left-0 flex w-64 flex-col bg-white shadow-xl">
            {content}
          </aside>
        </div>
      )}
    </>
  );
}
