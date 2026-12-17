import { useEffect, useRef, useState } from 'react';
import { Building2, ChevronDown, HelpCircle, KeyRound, LogOut } from 'lucide-react';
import { useAuth } from '../authStore';
import type { AuthProvider } from '../lib/auth';
import ChangePasswordModal from './auth/ChangePasswordModal';
import PushToggle from './PushToggle';
import BrandingSettings from './BrandingSettings';
import GuideModal from './guide/GuideModal';

/**
 * 이용 안내를 한 번 본 사람.
 *
 * 사람마다 따로 센다 — 한 상사에서 대표님이 보셨다고 직원분이 본 것은 아니다.
 */
const GUIDE_SEEN_KEY = 'carvior-biz-guide-seen';

const PROVIDER_LABEL: Record<AuthProvider, string> = {
  KAKAO: '카카오',
  NAVER: '네이버',
  LOCAL: '사내 계정',
};

export default function UserMenu() {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [brandOpen, setBrandOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  /*
    처음 들어오신 분께는 저절로 한 번 연다.

    메뉴 안에만 두면 정작 필요한 사람이 못 찾는다 — 상사를 막 열어 드린 대표님은
    직원 0명에 자료도 빈 화면을 받으시는데, 거기서 "내 이름을 눌러 보자" 는 생각이
    나지 않는다. 그 한 번이 전화 한 통을 줄인다.

    localStorage 를 못 쓰는 환경(사생활 보호 모드)에서는 조용히 넘어간다 — 안내를
    못 띄우는 것이 로그인을 막을 이유는 아니다.
  */
  useEffect(() => {
    if (!user) return;
    const key = `${GUIDE_SEEN_KEY}:${user.id}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
    } catch {
      return;
    }
    setGuideOpen(true);
  }, [user]);

  // 바깥 클릭·ESC로 닫기
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!user) return null;

  const roleLabel = user.role === 'ADMIN' ? '관리자' : '직원';
  const providerLabel = user.provider ? PROVIDER_LABEL[user.provider] : '사내 계정';

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex items-center gap-2 rounded-lg py-1.5 pl-1.5 pr-2 transition-colors ${open ? 'bg-slate-100' : 'hover:bg-slate-100'}`}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[12px] font-bold text-white">
          {user.name.slice(0, 1)}
        </span>
        {/* 모바일에선 이름까지만, 데스크탑에선 역할도 같이 */}
        {/* 휴대폰에서는 이름 대신 동그라미만 — 이게 넓어서 제목이 눌렸다 */}
        <span className="hidden text-left leading-tight lg:block">
          <span className="block text-[13px] font-semibold text-slate-700">{user.name}</span>
          <span className="block text-[11px] text-slate-400">{roleLabel} · {providerLabel}</span>
        </span>
        <ChevronDown size={14} className={`hidden shrink-0 text-slate-400 transition-transform sm:block ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div role="menu" className="absolute right-0 top-full z-20 mt-1.5 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
          <div className="border-b border-slate-100 px-3.5 py-3">
            <p className="truncate text-sm font-semibold text-slate-700">{user.name}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{roleLabel} · {providerLabel}</p>
          </div>
          <PushToggle />
          {/*
            상호·로고·대문 사진. 관리자만 보인다 — 간판은 상사 한 곳의 것이라
            직원이 각자 바꾸면 서로 다른 화면을 보게 된다(서버도 다시 막는다).
          */}
          {user.role === 'ADMIN' && (
            <button
              onClick={() => { setOpen(false); setBrandOpen(true); }}
              className="flex w-full items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              <Building2 size={15} /> 상사 설정
            </button>
          )}
          <button
            onClick={() => { setOpen(false); setGuideOpen(true); }}
            className="flex w-full items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            <HelpCircle size={15} /> 이용 안내
          </button>
          {/*
            카카오·네이버로만 들어오는 사람에게는 안 보인다 — 그쪽 계정에는 비밀번호가
            없어서, 눌러 봐야 "비밀번호를 쓰지 않는 계정입니다"만 나온다.
          */}
          {(user.provider ?? 'LOCAL') === 'LOCAL' && (
            <button
              onClick={() => { setOpen(false); setPwOpen(true); }}
              className="flex w-full items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              <KeyRound size={15} /> 비밀번호 변경
            </button>
          )}
          <button
            onClick={() => { setOpen(false); logout(); }}
            className="flex w-full items-center gap-2 px-3.5 py-2.5 text-sm font-medium text-slate-600 hover:bg-red-50 hover:text-red-600"
          >
            <LogOut size={15} /> 로그아웃
          </button>
        </div>
      )}

      {pwOpen && <ChangePasswordModal onClose={() => setPwOpen(false)} />}
      {brandOpen && <BrandingSettings onClose={() => setBrandOpen(false)} />}
      {guideOpen && <GuideModal role={user.role} onClose={() => setGuideOpen(false)} />}
    </div>
  );
}
