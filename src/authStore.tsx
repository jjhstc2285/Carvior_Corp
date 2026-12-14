import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getToken, UNAUTHORIZED_EVENT } from './lib/api';
import { fetchMe, loginWithCarvior, logoutLocal, type AuthUser } from './lib/auth';
import { connectSocket, disconnectSocket } from './lib/socket';
import { syncPushSubscription } from './lib/push';

interface AuthStore {
  user: AuthUser | null;
  /** 저장된 토큰으로 세션 복구를 시도하는 동안 true */
  loading: boolean;
  login: (user: AuthUser) => void;
  /** carvior 에서 넘어오다 생긴 안내(승인 대기 등). 없으면 null. */
  handoffNotice: string | null;
  logout: () => void;
}

const AuthContext = createContext<AuthStore | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  /** carvior 에서 넘어오다 생긴 안내 — 로그인 화면에 한 줄로 보여준다. */
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  /**
   * carvior.store 에서 넘어오셨는지 먼저 본다.
   *
   * 마이페이지 메뉴의 "카비어 비즈"를 누르시면 표가 주소 뒤(#)에 실려 온다.
   * 물음표(?)가 아니라 # 뒤에 싣는 이유: # 뒤는 **서버로 안 간다.** 중간 프록시
   * 접속기록·리퍼러에 표가 남지 않는다. 쓰고 나면 주소에서도 바로 지운다 —
   * 그대로 두면 새로고침할 때마다 만료된 표로 다시 시도하고, 주소를 복사해
   * 공유하는 순간 그 표가 따라간다.
   */
  useEffect(() => {
    const hash = window.location.hash;
    const m = /[#&]carvior=([^&]+)/.exec(hash);
    if (!m) return;

    const token = decodeURIComponent(m[1]);
    // 먼저 지운다. 아래가 실패해도 표는 주소에 남으면 안 된다.
    window.history.replaceState(null, '', window.location.pathname + window.location.search);

    let cancelled = false;
    setLoading(true);
    loginWithCarvior(token)
      .then((res) => {
        if (cancelled) return;
        if ('applied' in res) {
          setHandoffNotice(
            res.shopName + ' 가입 신청이 올라갔습니다. 대표님이 승인하시면 바로 들어오실 수 있습니다.',
          );
          return;
        }
        setUser(res);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setHandoffNotice(e instanceof Error ? e.message : '카비어에서 넘어오지 못했습니다. 다시 눌러 주세요.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 새로고침해도 로그인이 유지되게, 저장된 토큰으로 내 정보를 다시 받아온다.
  // 서버에서 확인하므로 퇴사·권한변경이 즉시 반영된다.
  useEffect(() => {
    if (!getToken()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    fetchMe()
      .then((me) => {
        if (!cancelled) setUser(me);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 토큰이 만료되면 API 계층이 이 이벤트를 쏜다 → 로그인 화면으로
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  // 실시간 채널은 로그인 상태에만 붙여둔다. 소켓 인증에 로그인 토큰을 쓰므로
  // 로그인 이후에 붙여야 하고, 로그아웃하면 남의 알림이 흘러들지 않게 끊는다.
  useEffect(() => {
    if (!user) {
      disconnectSocket();
      return;
    }
    connectSocket();
    // 이미 알림을 켜둔 기기면 구독을 서버에 다시 저장한다 —
    // 같은 기기에서 계정을 바꿔 로그인한 경우 알림이 엉뚱한 사람에게 가지 않게.
    void syncPushSubscription();
    // 사용기록을 지워 단말 키가 날아갔으면 사무실 안에서 조용히 되찾는다.
    return () => {
      disconnectSocket();
    };
  }, [user]);

  const logout = useCallback(() => {
    logoutLocal();
    setUser(null);
  }, []);

  const value = useMemo<AuthStore>(
    () => ({ user, loading, login: setUser, logout, handoffNotice }),
    [user, loading, logout, handoffNotice],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthStore {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
