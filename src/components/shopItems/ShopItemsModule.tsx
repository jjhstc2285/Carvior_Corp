import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, Lock, MapPin, Pencil, RefreshCw,
  Search, ShieldCheck, Truck, UserPlus, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import type { Role, Vendor } from '../../types';
import { useStore } from '../../store';
import { useParkingLayout } from '../parking/useParkingLayout';
import InspectionOrderModal, { type InspectionOrderSeed } from '../inspection/InspectionOrderModal';
import { slotsOf } from '../../lib/parkingLayout';

/**
 * 상사매물 — 우리 상사 사람이 carvior.store 에 올린 차와 거기서 신청한 검차.
 *
 * 왜 검차 관리와 따로 두나.
 * 검차 관리는 **이 화면에서 맡긴 것**만 뜬다(발주사 코드로 긁어 온다). 직원이 자기
 * 폰으로 carvior.store 앱에 올린 매물이나 거기서 직접 넣은 신청은 상사 쪽에서
 * 아예 안 보였다 — 대표님이 "우리 직원이 올린 차가 왜 여기 없냐"고 물으시는 자리가
 * 바로 이것이다. 여기는 **사람 기준**으로 모은다: 소속이 승인된 분들 것 전부.
 *
 * 한 줄 표인 까닭은 상사에서 쓰던 표가 그 모양이기 때문이다. 차량번호로 찾고
 * 눈으로 훑는 것이 이 일의 전부라, 카드로 깔면 한 화면에 열 대도 못 본다.
 *
 * 한 표에 세 갈래가 섞여 있다.
 * - 매물: carvior.store 에 올라간 차
 * - 검차 신청: 거기서 맡긴 진단
 * - 우리 차고: 차량 관리에만 있는 차 — **카비어는 모르는 차다**
 *
 * 셋을 가른 채로 두지 않는 까닭은, 대표님이 보시려는 것이 "우리 차 전부"이기
 * 때문이다. 갈래별로 화면이 나뉘면 같은 차를 세 군데서 찾아야 하고, 어느 화면에도
 * 없는 차(= 들여놓고 아무것도 안 한 차)는 영영 안 보인다. 바로 그 차가 평가사를
 * 불러야 할 차다.
 *
 * 번호가 겹치면 줄을 하나로 합친다 — 차고 값으로 카비어 줄의 빈 칸을 채운다(서버).
 */

interface ShopRow {
  /** 'ours' 는 카비어가 모르는 차 — 우리 차고(차량 관리)에만 있는 줄 */
  kind: 'item' | 'booking' | 'ours';
  /** 카비어 건은 숫자, 우리 차고 차는 cuid */
  id: number | string;
  carNumber: string | null;
  title: string | null;
  memo: string | null;
  accident: boolean;
  hasReport: boolean;
  inspectedAt: string | null;
  year: string | null;
  mileage: number | null;
  fuel: string | null;
  transmission: string | null;
  color: string | null;
  price: number | null;
  photo: string | null;
  ownerName: string | null;
  ownerPhone: string | null;
  status: string | null;
  saleStage: string | null;
  selfRegistered: boolean;
  at: string | null;
  visitAt?: string | null;
  driver?: string | null;
  source?: string | null;
  requestType?: string | null;
  /** 우리 주차장 어디에 서 있나 — 비즈 주차관리에서 붙여 준 값 */
  parking?: { id: string; lot: string; zone: string; slot: string; where: string; status: string };
  /** 'LISTED' 면 스마트옥션에 이미 올라가 있다 */
  saleStatus?: string | null;
  /** 상품화가 어디까지 왔나 — 상품화 일정에 줄이 있는 차만 */
  prep?: { done: number; total: number; next: string | null; days: number; late: boolean };
  /** 지금 어디 가 있나 — 누가 찍어 둔 차만 */
  work?: {
    place: string; placeLabel: string; away: boolean;
    vendorName: string; sentOn: string | null; awayDays: number | null; memo: string;
  };
}

interface ShopItems {
  ok: boolean;
  /** 카비어 운영자인가 — 사업자등록번호를 적을 수 있는 사람 */
  canEdit: boolean;
  /**
   * 차량 정보를 고칠 수 있는가 — 보기 전용으로 열지 가른다.
   *
   * 서버가 셈해서 보낸다. 화면이 직급 글자를 다시 읽으면 두 곳에서 같은 규칙을 세게
   * 되고, 한쪽만 고쳐지는 날 화면과 서버가 다른 말을 한다.
   */
  canEditVehicles?: boolean;
  reason?: string;
  bizNumber: string;
  /** 이 날짜 뒤의 건만 왔다 */
  since?: string;
  members: { id: number; name: string }[];
  rows: ShopRow[];
}

interface Applicant {
  id: number;
  name: string | null;
  phone: string | null;
  companyName: string | null;
}

type KindFilter = 'all' | 'item' | 'booking' | 'ours';

/*
  언제 것을 볼 것인가.

  'recent' 는 11월 이후 전부(기본). 그 앞은 테스트 접수라 진짜 차가 묻힌다.
  'all' 은 전체 기간. 그 밖에는 'YYYY-MM' — 그 달에 들어온 것만 본다.

  달을 고르는 순간 뜻이 하나 바뀐다: 평소에는 아직 서 있는 차를 날짜로 안 자르는데
  (전체매물은 "지금 마당에 뭐가 있나"를 보는 자리다), 12월을 고르셨으면 12월에
  들어온 차를 보시려는 것이라 서 있는 차도 그 달 것만 남는다. 서버가 그렇게 센다.
*/
type Period = 'recent' | 'all' | string;

/** 고를 수 있는 달 — 오늘부터 열여덟 달. 더 옛날은 '전체 기간'으로 본다. */
function monthChoices(): string[] {
  const out: string[] = [];
  const d = new Date();
  for (let i = 0; i < 18; i++) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    d.setMonth(d.getMonth() - 1);
  }
  return out;
}

/** 'YYYY-MM' → 그 달 말일. 윤년·30일 달을 직접 세지 않는다. */
function lastDayOf(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

/** 달을 앞뒤로 옮긴다. 'recent'·'all' 에서 누르면 이번 달부터 센다. */
function shiftMonth(period: Period, by: number): string {
  const base = /^\d{4}-\d{2}$/.test(period) ? period : monthChoices()[0];
  const [y, m] = base.split('-').map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function periodLabel(period: Period): string {
  if (period === 'recent') return '11월 이후';
  if (period === 'all') return '전체 기간';
  return period.replace('-', '.');
}

/** '어디 가 있나' 로 거르기 — 'away' 는 나가 있는 차 전부 */
type PlaceFilter = 'all' | 'away' | string;

/** 왜 비었는지 — 빈 표만 띄우면 고장인지 자료가 없는 건지 알 수가 없다. */
const REASONS: Record<string, { title: string; detail: string }> = {
  'no-biz-number': {
    title: '아직 사업자등록번호가 등록돼 있지 않습니다.',
    detail:
      '상사매물은 사업자등록번호로 우리 상사 사람을 가립니다. 카비어 담당자에게 상사 사업자등록번호 등록을 요청해 주세요.',
  },
  'no-biz-number-operator': {
    title: '이 상사에 사업자등록번호가 아직 없습니다.',
    detail: '아래에 적으면 바로 켜집니다 — 이 번호로 "우리 상사 사람"을 가립니다.',
  },
  'no-lookup-key': {
    title: '카비어 연동이 열려 있지 않습니다.',
    detail: '카비어 담당자에게 상사매물 연동을 요청해 주세요.',
  },
  'no-tenant': {
    title: '상사를 확인하지 못했습니다.',
    detail: '로그아웃했다가 다시 들어와 주세요.',
  },
  refused: {
    title: '카비어가 조회를 거절했습니다.',
    detail: '잠시 뒤 다시 눌러 보시고, 계속 같으면 카비어 담당자에게 알려 주세요.',
  },
  unreachable: {
    title: '카비어에 닿지 못했습니다.',
    detail: '서버가 잠시 멈춰 있을 수 있습니다. 1~2분 뒤 다시 눌러 주세요.',
  },
};

function manWon(v: number | null): string {
  if (v == null) return '-';
  // store_items 는 만원 단위로 적고 bookings 는 원 단위로 적는다. 10만 넘으면 원이다.
  const man = v >= 100000 ? Math.round(v / 10000) : v;
  return `${man.toLocaleString()}만`;
}

/** 오늘 — 찍을 때 기본값. 어제 일을 적는 경우가 있어 고칠 수 있게 둔다. */
function todayStr(): string {
  const d = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function shortDate(v: string | null | undefined): string {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v).slice(0, 10);
  return `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 상태 — 지금 이 차가 어디쯤인가.
 *
 * 전에는 안 띄웠는데, 그래서 취소된 검차가 "우리 상사 차"인 양 목록 맨 위에
 * 앉아 있었다. 사진이 없는 것도 취소라서 진단을 안 간 것인데, 줄만 봐서는
 * 사진이 빠진 걸로 읽힌다. 상태를 적으면 그 줄이 왜 그 모양인지가 같이 읽힌다.
 */
/** 주차 상태 — 서버는 코드로, 화면은 우리말로 */
const PARKING_STATUS_LABEL: Record<string, string> = {
  DISPLAY: '전시중',
  RESERVED: '예약중',
  SOLD: '판매완료',
  MOVING: '이동중',
  REPAIR: '수정중',
};
const PARKING_STATUS_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(PARKING_STATUS_LABEL).map(([k, v]) => [v, k]),
);

/*
  차가 지금 어디 가 있나.

  주차위치와 다른 것이다 — 주차위치는 "우리 주차장 몇 번 칸"이고 여기는 "우리 마당에
  있기는 한가"다. 판금집에 가 있는 차는 주차 칸이 비어 있지만 없어진 차가 아니다.
*/
const WORK_PLACE_LABEL: Record<string, string> = {
  SHOP: '우리 마당',
  DENT: '판금집',
  GARAGE: '공업사',
  POLISH: '광택집',
  PERFORMANCE: '성능점검',
  OTHER: '그 밖',
};

/** 나가 있는 차의 뱃지 색 — 우리 마당만 연하게 둔다 */
const WORK_PLACE_TONE: Record<string, string> = {
  SHOP: 'bg-slate-50 text-slate-400',
  DENT: 'bg-orange-50 text-orange-600',
  GARAGE: 'bg-rose-50 text-rose-600',
  POLISH: 'bg-sky-50 text-sky-600',
  PERFORMANCE: 'bg-violet-50 text-violet-600',
  OTHER: 'bg-slate-100 text-slate-500',
};

const ITEM_STATUS: Record<string, { label: string; tone: string; past?: true }> = {
  active: { label: '판매중', tone: 'bg-emerald-50 text-emerald-600' },
  pending: { label: '검토중', tone: 'bg-amber-50 text-amber-600' },
  sold: { label: '판매완료', tone: 'bg-slate-100 text-slate-500', past: true },
  closed: { label: '종료', tone: 'bg-slate-100 text-slate-500', past: true },
  hidden: { label: '숨김', tone: 'bg-slate-100 text-slate-400', past: true },
};

const BOOKING_STATUS: Record<string, { label: string; tone: string; past?: true }> = {
  PENDING: { label: '접수', tone: 'bg-sky-50 text-sky-600' },
  ASSIGNED: { label: '배정', tone: 'bg-indigo-50 text-indigo-600' },
  IN_PROGRESS: { label: '진단중', tone: 'bg-indigo-50 text-indigo-600' },
  COMPLETED: { label: '진단완료', tone: 'bg-emerald-50 text-emerald-600' },
  CANCELLED: { label: '취소', tone: 'bg-rose-50 text-rose-500', past: true },
};

/*
  우리 차고 차의 상태 — 차량 관리에서 쓰던 말 그대로.

  매물·검차와 섞어 쓰지 않는다. 같은 '판매완료'라도 매물은 carvior.store 에서
  내려간 것이고 여기는 차가 상사 마당을 떠난 것이라, 한 말로 적으면 어느 쪽인지
  알 수가 없다.
*/
const OURS_STATUS: Record<string, { label: string; tone: string; past?: true }> = {
  stock: { label: '입고', tone: 'bg-slate-100 text-slate-600' },
  prepared: { label: '상품화', tone: 'bg-sky-50 text-sky-600' },
  advertised: { label: '광고중', tone: 'bg-emerald-50 text-emerald-600' },
  sold: { label: '매도완료', tone: 'bg-slate-100 text-slate-500', past: true },
};

function statusOf(r: ShopRow) {
  const map = r.kind === 'ours' ? OURS_STATUS : r.kind === 'item' ? ITEM_STATUS : BOOKING_STATUS;
  return map[r.status ?? ''] ?? null;
}

/*
  평가사를 부를 수 있는 차인가.

  진단 리포트가 이미 있으면 부를 일이 없고, 검차 줄은 그 자체가 이미 맡긴 건이다
  (취소된 건은 서버가 아예 안 보낸다). 번호가 없는 차도 못 부른다 — 평가사가
  찾아갈 차를 번호로 가리기 때문이다.

  그래서 남는 것은 두 가지다: 우리 차고에만 있는 차, 그리고 carvior.store 에 올렸지만
  진단은 안 받은 매물. 바로 그 차들이 "평가사 한번 불러 봐" 하는 차다.
*/
function canInspect(r: ShopRow): boolean {
  if (!r.carNumber || r.carNumber.replace(/[^0-9가-힣]/g, '').length < 5) return false;
  if (r.hasReport) return false;
  return r.kind === 'ours' || r.kind === 'item';
}

/** 끝난 건인가 — 판매완료·종료·숨김·취소. 기본으로는 접어 둔다. */
function isPast(r: ShopRow) {
  return statusOf(r)?.past === true;
}

export default function ShopItemsModule({ role }: { role: Role }) {
  const { state } = useStore();
  const { lots } = useParkingLayout();
  const [data, setData] = useState<ShopItems | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /*
    바꾸는 단추를 띄울까 — 대표님·사무장님, 그리고 **권한을 넘겨받은 직원**.

    보는 것과 바꾸는 것은 다르다 — 판매완료·출품은 carvior.store 에 게시된 실제
    매물을 건드리고, 평가사를 부르면 진단비가 상사 청구에 올라간다.

    ⚠ 역할(ADMIN)로 가리지 않는다. 차 담당 직원 한 분께 넘기려고 ADMIN 을 달면
      급여·정산 장부까지 통째로 열린다. 그래서 따로 둔 권한이다.

    값은 서버가 셈해서 보내 준다. 아직 안 받았으면(첫 그림) 역할로 임시로 센다 —
    대표님 화면에서 단추가 한 번 깜빡 사라지는 것을 막으려는 것뿐이고, 실제로 막는
    것은 늘 서버다.
  */
  const canAct = data?.canEditVehicles ?? role === 'ADMIN';
  const [kind, setKind] = useState<KindFilter>('all');
  const [owner, setOwner] = useState('all');
  const [q, setQ] = useState('');
  const [showPast, setShowPast] = useState(false);
  /*
    언제부터 볼 것인가.

    기본은 11월 이후다(그 앞은 테스트 접수라 진짜 차가 묻힌다). 그런데 그 경계
    때문에 진단이 끝난 예전 검차가 통째로 안 보였고, "매물 올리기 단추가 어디
    있냐"는 물음이 거기서 나왔다 — 단추가 붙을 줄 자체가 안 깔려 있었던 것이다.
  */
  const [period, setPeriod] = useState<Period>('recent');
  /** 지금 어디 가 있나로 거르기 — "나가 있는 차만" 을 한 번에 보려고 둔다 */
  const [place, setPlace] = useState<PlaceFilter>('all');
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [reviewing, setReviewing] = useState<number | null>(null);
  /** 지금 손대고 있는 줄 — "kind-id" */
  const [acting, setActing] = useState<string | null>(null);
  /** 매물로 올리는 중인 검차 건과 적고 있는 값 */
  const [listing, setListing] = useState<{ row: ShopRow; price: string; contact: string; year: string } | null>(null);
  /** 평가사를 부르는 중인 차 — 창에 미리 채워 넣을 값 */
  const [inspecting, setInspecting] = useState<InspectionOrderSeed | null>(null);
  /** 눌러서 들여다보는 중인 차 — 권한이 없으면 보기 전용으로 열린다 */
  const [detail, setDetail] = useState<ShopRow | null>(null);
  /** 어디 보냈는지 찍는 중인 차와 적고 있는 값 */
  const [stamping, setStamping] = useState<{
    row: ShopRow; place: string; vendorName: string; on: string; memo: string;
  } | null>(null);
  /** 거래처 대장 — 보낸 집을 고르는 데 쓴다. 못 받아와도 직접 칠 수 있다. */
  const [vendors, setVendors] = useState<Vendor[]>([]);
  /** 주차장에 세우는 중인 차와 고른 자리 */
  const [parkingFor, setParkingFor] = useState<{ row: ShopRow; lot: string; zone: string; slot: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      /*
        기간을 주소에 싣는다.

        달을 고르면 since·until 을 둘 다 보낸다 — until 이 없으면 저쪽은 "그 뒤로
        전부"로 읽어서, 12월을 골라도 1월 차가 같이 올라온다.
      */
      const range =
        period === 'all' ? '&since=2015-01-01'
        : period === 'recent' ? ''
        : `&since=${period}-01&until=${lastDayOf(period)}`;
      setData(await api<ShopItems>(`/carvior/shop-items?limit=500${range}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : '불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [period]);

  /*
    소속 신청은 따로 읽는다 — 매물이 못 떠도(번호 미등록 등) 신청은 보여야 한다.
    여기서 승인하면 바로 아래 표에 그분 차가 늘어난다. 한 화면에서 원인과 결과가
    보여야 "승인했는데 왜 안 뜨지"가 안 생긴다.
  */
  // 거래처 대장은 자주 안 바뀐다 — 화면 열 때 한 번만 받는다
  useEffect(() => {
    void api<Vendor[]>('/vendors').then(setVendors).catch(() => {
      // 못 받아와도 보낸 집은 직접 칠 수 있다. 추천만 안 뜬다.
    });
  }, []);

  const loadApplicants = useCallback(async () => {
    try {
      setApplicants(await api<Applicant[]>('/carvior/shop-applicants'));
    } catch {
      setApplicants([]);
    }
  }, []);

  const review = async (id: number, name: string, action: 'approve' | 'reject') => {
    setReviewing(id);
    try {
      await api(`/carvior/shop-applicants/${id}`, { method: 'PATCH', body: { action } });
      await Promise.all([loadApplicants(), load()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : `${name} 처리에 실패했습니다.`);
    } finally {
      setReviewing(null);
    }
  };

  /** 판매완료 ↔ 되돌리기. 누른 줄만 잠근다 — 목록 전체가 멈추면 뭘 눌렀는지 모른다. */
  const toggleSold = async (r: ShopRow) => {
    const sold = r.status !== 'sold';
    if (sold && !confirm(`${r.title ?? r.carNumber ?? '이 차'} — 판매완료로 바꿀까요?\n전체매물에서 내려갑니다.`)) return;
    setActing(`${r.kind}-${r.id}`);
    try {
      await api(`/carvior/shop-items/${r.id}/sold`, { method: 'PATCH', body: { sold } });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '바꾸지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  const submitListing = async () => {
    if (!listing) return;
    setActing(`booking-${listing.row.id}`);
    try {
      await api('/carvior/shop-items/from-booking', {
        method: 'POST',
        body: {
          bookingId: listing.row.id,
          priceManWon: Number(listing.price),
          contact: listing.contact,
        },
      });
      setListing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '올리지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  /** 주차 창을 연다 — 첫 주차장·첫 구역·첫 칸을 미리 골라 둔다. */
  const openPark = (row: ShopRow) => {
    const first = lots[0];
    setParkingFor({
      row,
      lot: first?.lot ?? '',
      zone: first?.zones[0] ?? '',
      slot: first ? (slotsOf(first)[0] ?? '') : '',
    });
  };

  /**
   * 지금 어디 있는지 찍는다.
   *
   * 우리 마당으로 되돌리면 날짜는 '돌아온 날'로 간다 — 서버가 업체 이름과 내보낸
   * 날을 비운다. 안 비우면 "우리 마당에 있는데 대산에 보냄" 같은 줄이 남는다.
   */
  const stamp = async () => {
    if (!stamping) return;
    const { row, place: to, vendorName, on, memo } = stamping;
    if (!row.carNumber) return;
    const home = to === 'SHOP';
    setActing(`${row.kind}-${row.id}`);
    try {
      await api('/vehicles/work-stage', {
        method: 'POST',
        body: {
          vehicleNumber: row.carNumber,
          place: to,
          vendorName: home ? '' : vendorName.trim(),
          sentOn: home ? undefined : (on || undefined),
          backOn: home ? (on || undefined) : undefined,
          memo: memo.trim(),
        },
      });
      setStamping(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '자리를 적지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  /**
   * 주차장에 세운다 — 주차관리의 등록과 같은 자리(POST /parking)를 쓴다.
   *
   * 여기서 따로 쓰지 않는 까닭: 한 칸에 한 대라는 규칙과 중복 검사가 그 안에 있다.
   * 베껴 쓰면 상사매물로 들어온 차만 두 대가 겹치는 날이 온다.
   */
  const park = async () => {
    if (!parkingFor) return;
    const { row, lot, zone, slot } = parkingFor;
    const employeeId = state.currentEmployeeId;
    if (!employeeId) { setError('로그인 정보를 찾지 못했습니다.'); return; }
    setActing(`${row.kind}-${row.id}`);
    try {
      await api('/parking', {
        method: 'POST',
        body: {
          lot, zone, slot,
          vehicleNumber: row.carNumber ?? '',
          vehicleModel: row.title ?? row.carNumber ?? '차명 미정',
          employeeId,
          memo: '상사매물에서 등록',
        },
      });
      setParkingFor(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '주차장에 세우지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  /** 주차 상태 바꾸기 — 전시중·예약중·판매완료·이동중·수정중 */
  const setParkingStatus = async (r: ShopRow, status: string) => {
    if (!r.parking) return;
    setActing(`${r.kind}-${r.id}`);
    try {
      await api(`/parking/${r.parking.id}`, { method: 'PATCH', body: { status } });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '상태를 바꾸지 못했습니다.');
    } finally {
      setActing(null);
    }
  };

  useEffect(() => {
    void load();
    void loadApplicants();
  }, [load, loadApplicants]);

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const key = q.trim().toLowerCase();
    return all.filter(r => {
      // 판 차와 취소된 검차가 섞이면 "지금 우리 상사에 뭐가 있나"가 안 보인다
      if (!showPast && isPast(r)) return false;
      if (kind !== 'all' && r.kind !== kind) return false;
      if (owner !== 'all' && (r.ownerName ?? '') !== owner) return false;
      // 'away' 는 자리를 가리지 않고 "나가 있기만 하면" — 판금집이든 공업사든
      if (place === 'away' && !r.work?.away) return false;
      if (place !== 'all' && place !== 'away' && r.work?.place !== place) return false;
      if (!key) return true;
      // 차량번호·차명·담당자·메모 — 상사에서 찾을 때 쓰는 네 가지
      // 차량번호·차명·담당자·메모·주차자리·보낸 집 — 상사에서 찾을 때 쓰는 것들
      return [r.carNumber, r.title, r.ownerName, r.memo, r.parking?.where, r.work?.vendorName]
        .some(v => (v ?? '').toLowerCase().includes(key));
    });
  }, [data, kind, owner, place, q, showPast]);

  const counts = useMemo(() => {
    const all = (data?.rows ?? []).filter(r => showPast || !isPast(r));
    return {
      all: all.length,
      item: all.filter(r => r.kind === 'item').length,
      booking: all.filter(r => r.kind === 'booking').length,
      ours: all.filter(r => r.kind === 'ours').length,
      away: all.filter(r => r.work?.away).length,
      past: (data?.rows ?? []).filter(isPast).length,
    };
  }, [data, showPast]);

  const owners = useMemo(() => {
    const names = new Set<string>();
    for (const r of data?.rows ?? []) if (r.ownerName) names.add(r.ownerName);
    return [...names].sort((a, b) => a.localeCompare(b, 'ko'));
  }, [data]);

  /*
    왜 비었는지 — 번호가 없을 때는 운영자용 문구로 갈아 끼운다. 운영자에게
    "담당자에게 요청하세요"는 자기한테 요청하라는 말이 된다.
  */
  const reasonKey =
    data?.reason === 'no-biz-number' && data.canEdit ? 'no-biz-number-operator' : (data?.reason ?? '');
  const notice = !loading && data && !data.ok ? REASONS[reasonKey] : undefined;

  return (
    // 여백은 화면마다 제각각이면 안 된다 — 검차 관리와 같은 값을 쓴다
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-slate-900">상사매물</h2>
          <p className="text-xs text-slate-500">
            카비어에 올린 차·신청한 검차에 우리 차고(차량 관리) 차를 더해 한 표로 봅니다.
            {data?.members.length ? ` · 직원 ${data.members.length}명` : ''}
          </p>
          {data?.canEdit && data.ok && data.bizNumber && (
            <div className="mt-1.5">
              <BizNumberEditor current={data.bizNumber} onSaved={() => void load()} />
            </div>
          )}
        </div>
        <button
          onClick={() => { void load(); void loadApplicants(); }}
          disabled={loading}
          className="flex items-center gap-1 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-indigo-300 disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> 새로고침
        </button>
      </div>

      {error && (
        <p className="flex items-start gap-1.5 rounded-xl bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          {error}
        </p>
      )}

      {notice && (
        <div className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-4 py-3 text-xs font-medium text-amber-800">
          <AlertTriangle size={14} className="mt-px shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{notice.title}</p>
            <p className="mt-0.5 text-amber-700">{notice.detail}</p>
            {data?.canEdit && data.reason === 'no-biz-number' && (
              <div className="mt-2">
                <BizNumberEditor current="" onSaved={() => void load()} />
              </div>
            )}
          </div>
        </div>
      )}

      {/*
        소속 신청 — 승인해야 그분 차가 아래 표에 들어온다.

        전에는 이 승인을 카비어 대시보드에서만 할 수 있었다. 상사에서 "우리 직원"을
        보는 자리는 비즈인데 승인만 다른 제품으로 가라고 하면, 대표님이 직원 하나
        받을 때마다 두 제품을 오가야 한다 — 게다가 그쪽은 카비어 운영자 화면이다.
      */}
      {applicants.length > 0 && (
        <div className="rounded-2xl bg-white p-4 ring-1 ring-indigo-200">
          <p className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
            <UserPlus size={15} className="text-indigo-500" />
            소속 신청 {applicants.length}건
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            승인하시면 그분이 카비어에 올린 차와 신청한 검차가 아래 목록에 들어옵니다.
          </p>
          <div className="mt-3 space-y-2">
            {applicants.map(a => (
              <div
                key={a.id}
                className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5"
              >
                <span className="text-sm font-semibold text-slate-800">{a.name ?? '이름 없음'}</span>
                {a.phone && <span className="text-xs text-slate-500">{a.phone}</span>}
                {a.companyName && (
                  <span className="rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-500 ring-1 ring-slate-200">
                    {a.companyName}
                  </span>
                )}
                <div className="ml-auto flex gap-1.5">
                  <button
                    onClick={() => void review(a.id, a.name ?? '', 'approve')}
                    disabled={reviewing === a.id}
                    className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Check size={12} /> 승인
                  </button>
                  <button
                    onClick={() => void review(a.id, a.name ?? '', 'reject')}
                    disabled={reviewing === a.id}
                    className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-500 ring-1 ring-slate-200 hover:ring-rose-300 disabled:opacity-50"
                  >
                    <X size={12} /> 거절
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/*
        필터 — 한 자리에 모아 둔다.

        전에는 칩·단추·고르는 칸이 한 줄에 뒤섞여 있어서, 갈래를 고르는 것과 기간을
        고르는 것이 같은 생김새로 나란히 있었다. 둘은 하는 일이 다르다 — 위는 "무엇을
        볼까", 아래는 "그중 어느 것만 볼까"다. 줄을 갈라 두면 눈이 한 번에 찾는다.
      */}
      <div className="rounded-2xl bg-white ring-1 ring-slate-200">
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2.5">
          {([
            ['all', '전체', counts.all],
            ['item', '매물', counts.item],
            ['booking', '검차 신청', counts.booking],
            ['ours', '우리 차고', counts.ours],
          ] as [KindFilter, string, number][]).map(([k, label, n]) => (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                kind === k
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-500 hover:bg-slate-100'
              }`}
            >
              {label} <span className={kind === k ? 'text-indigo-200' : 'text-slate-400'}>{n}</span>
            </button>
          ))}

          <div className="relative ml-auto">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="차량번호 · 차명 · 담당자 · 보낸 집"
              className="w-64 rounded-lg bg-slate-50 py-1.5 pl-8 pr-3 text-xs outline-none ring-1 ring-transparent focus:bg-white focus:ring-indigo-400 placeholder:text-slate-400"
            />
          </div>
        </div>

        <div className="h-px bg-slate-100" />

        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
          {/*
            기간 — 달을 고르거나 앞뒤로 넘긴다.

            화살표를 둔 까닭: 월별로 보실 때 하는 일은 "지난달은 어땠나"라, 고르는 칸을
            열었다 닫았다 하는 것보다 한 번 누르는 편이 빠르다. 다음 달로는 못 간다 —
            아직 오지 않은 달이다.
          */}
          <div className="flex items-center gap-0.5 rounded-lg bg-slate-50 p-0.5">
            <button
              onClick={() => setPeriod(shiftMonth(period, -1))}
              title="앞 달"
              className="rounded-md px-1.5 py-1 text-slate-400 hover:bg-white hover:text-slate-700"
            >
              <ChevronLeft size={14} />
            </button>
            <select
              value={period}
              onChange={e => setPeriod(e.target.value)}
              className="rounded-md bg-transparent px-1 py-1 text-xs font-semibold text-slate-700 outline-none"
            >
              <option value="recent">11월 이후</option>
              <option value="all">전체 기간</option>
              <optgroup label="달별">
                {monthChoices().map(m => (
                  <option key={m} value={m}>{m.replace('-', '.')}</option>
                ))}
              </optgroup>
            </select>
            <button
              onClick={() => setPeriod(shiftMonth(period, 1))}
              disabled={period === monthChoices()[0]}
              title="다음 달"
              className="rounded-md px-1.5 py-1 text-slate-400 hover:bg-white hover:text-slate-700 disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          {/* 지금 어디 가 있나 — "나가 있는 차만" 이 제일 자주 찾는 것이다 */}
          <select
            value={place}
            onChange={e => setPlace(e.target.value)}
            className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 outline-none ring-1 ring-transparent focus:bg-white focus:ring-indigo-400"
          >
            <option value="all">자리 전체</option>
            <option value="away">나가 있는 차{counts.away ? ` ${counts.away}` : ''}</option>
            {Object.entries(WORK_PLACE_LABEL).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>

          {owners.length > 1 && (
            <select
              value={owner}
              onChange={e => setOwner(e.target.value)}
              className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 outline-none ring-1 ring-transparent focus:bg-white focus:ring-indigo-400"
            >
              <option value="all">담당자 전체</option>
              {owners.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          )}

          {counts.past > 0 && (
            <button
              onClick={() => setShowPast(v => !v)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                showPast ? 'bg-slate-700 text-white' : 'text-slate-400 hover:bg-slate-100'
              }`}
            >
              지난 건 {counts.past}
            </button>
          )}

          {/* 고른 것을 한 줄로 되읽어 준다 — 왜 적게 나왔는지가 여기서 보인다 */}
          <span className="ml-auto text-[11px] text-slate-400">
            {periodLabel(period)}
            {place !== 'all' && ` · ${place === 'away' ? '나가 있는 차' : (WORK_PLACE_LABEL[place] ?? place)}`}
            {' · '}{rows.length}건
          </span>
        </div>
      </div>

      {/*
        카드로 깐다 — 표가 아니라.

        칸을 열넷 늘어놓은 표였다가, 사진을 키우려고 카드로 깔았다가, 상사에서 쓰시던
        모양으로 돌아왔다 — 한 줄에 한 대. 칸은 다섯이면 되고(사진·차량·가격·담당자·
        등록일), 사진은 왼쪽에 외관 한 장만 둔다. 카드는 줄마다 높이가 달라져서 위에서
        아래로 훑는 눈을 자꾸 세웠다.
      */}
      {loading ? (
        <p className="rounded-2xl bg-white px-4 py-16 text-center text-sm text-slate-400 ring-1 ring-slate-200">
          불러오는 중…
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-2xl bg-white px-4 py-16 text-center text-sm text-slate-400 ring-1 ring-slate-200">
          {data?.rows.length ? '찾는 차가 없습니다.' : '아직 올라온 차가 없습니다.'}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200">
          <table className="w-full min-w-[1360px] border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/60 text-[11px] text-slate-400">
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">차량번호</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">차종</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">주차위치</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">관리</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">담당자</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">사진</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">차량·판매자 메모</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">상태</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">상품화</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">지금 자리</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold text-right">연식</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold text-right">주행(km)</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">연료</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">미션</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold">색상</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold text-right">가격(만원)</th>
                  <th className="whitespace-nowrap px-2 py-2 font-semibold text-right">등록일</th>
                {canAct && <th className="whitespace-nowrap px-2 py-2 text-right font-semibold">작업</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <ShopLine
                  key={`${r.kind}-${r.id}`}
                  row={r}
                  canAct={canAct}
                  busy={acting === `${r.kind}-${r.id}`}
                  onSold={() => void toggleSold(r)}
                  onList={() => setListing({ row: r, price: '', contact: r.ownerPhone ?? '', year: r.year ?? '' })}
                  onPark={() => openPark(r)}
                  onOpen={() => setDetail(r)}
                  onStamp={() => setStamping({
                    row: r,
                    place: r.work?.place ?? 'DENT',
                    vendorName: r.work?.vendorName ?? '',
                    on: todayStr(),
                    memo: r.work?.memo ?? '',
                  })}
                  onInspect={() => setInspecting({
                    carNumber: r.carNumber,
                    carModel: r.title,
                    carOwner: r.ownerName,
                    customerContact: r.ownerPhone,
                  })}
                  onParkingStatus={st => void setParkingStatus(r, st)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}


      {/*
        매물 올리기 — 사람이 적을 것은 판매가와 연락처뿐이다.

        차명·주행·색상·사진은 진단에서 그대로 끌어온다. 상사가 다시 치게 하면 두 곳이
        어긋나고, 어느 쪽이 맞는지 알 수 없게 된다. 연식은 진단에 없어서 받아 둔다.
      */}
      {listing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          onClick={() => setListing(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">스마트옥션 출품</p>
                <p className="truncate text-[11px] text-slate-400">
                  {listing.row.title ?? listing.row.carNumber ?? '검차 건'}
                </p>
              </div>
              <button onClick={() => setListing(null)} className="shrink-0 text-slate-400 hover:text-slate-600">
                <X size={16} />
              </button>
            </div>

            <label className="mb-2 block">
              <span className="text-[11px] font-semibold text-slate-500">희망가 (만원)</span>
              <input
                type="number"
                value={listing.price}
                onChange={e => setListing(v => (v ? { ...v, price: e.target.value } : v))}
                placeholder="3000"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <label className="mb-2 block">
              <span className="text-[11px] font-semibold text-slate-500">연락처</span>
              <input
                value={listing.contact}
                onChange={e => setListing(v => (v ? { ...v, contact: e.target.value } : v))}
                placeholder="010-0000-0000"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <p className="mb-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              차 정보와 사진은 진단에서 가져옵니다. 올리면 <b>딜러 입찰이 바로 시작</b>됩니다.
              스마트옥션은 매물과 다른 자리라 상사매물에 매물 줄로 생기지 않고, 이 검차 줄에
              <b> 출품됨</b>이 붙습니다.
            </p>

            <div className="flex gap-2">
              <button
                onClick={() => setListing(null)}
                className="flex-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200"
              >
                그만두기
              </button>
              <button
                onClick={() => void submitListing()}
                disabled={!listing.price || !listing.contact || acting !== null}
                className="flex-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {acting ? '올리는 중…' : '스마트옥션에 출품'}
              </button>
            </div>
          </div>
        </div>
      )}


      {/*
        주차장에 세우기 — 자리는 주차관리가 쓰는 구조 그대로 고른다.

        여기에 칸 이름을 박아 두면 차량관리팀이 배치도를 고쳐도 이 창만 옛 자리를
        내민다. 그래서 같은 곳(useParkingLayout)에서 받아 쓴다.
      */}
      {parkingFor && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          onClick={() => setParkingFor(null)}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">주차장에 세우기</p>
                <p className="truncate text-[11px] text-slate-400">
                  {parkingFor.row.carNumber} · {parkingFor.row.title ?? '차명 미정'}
                </p>
              </div>
              <button onClick={() => setParkingFor(null)} className="shrink-0 text-slate-400 hover:text-slate-600">
                <X size={16} />
              </button>
            </div>

            <label className="mb-2 block">
              <span className="text-[11px] font-semibold text-slate-500">주차장</span>
              <select
                value={parkingFor.lot}
                onChange={e => {
                  const lot = lots.find(l => l.lot === e.target.value);
                  setParkingFor(v => v && {
                    ...v,
                    lot: e.target.value,
                    zone: lot?.zones[0] ?? '',
                    slot: lot ? (slotsOf(lot)[0] ?? '') : '',
                  });
                }}
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              >
                {lots.map(l => <option key={l.lot} value={l.lot}>{l.label || l.lot}</option>)}
              </select>
            </label>

            <div className="mb-3 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-500">구역</span>
                <select
                  value={parkingFor.zone}
                  onChange={e => setParkingFor(v => v && { ...v, zone: e.target.value })}
                  className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
                >
                  {(lots.find(l => l.lot === parkingFor.lot)?.zones ?? []).map(z => (
                    <option key={z} value={z}>{z}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-500">위치</span>
                <select
                  value={parkingFor.slot}
                  onChange={e => setParkingFor(v => v && { ...v, slot: e.target.value })}
                  className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
                >
                  {(() => {
                    const lot = lots.find(l => l.lot === parkingFor.lot);
                    return (lot ? slotsOf(lot) : []).map(sl => <option key={sl} value={sl}>{sl}</option>);
                  })()}
                </select>
              </label>
            </div>

            <p className="mb-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              한 칸에는 한 대만 섭니다. 이미 차가 있는 칸을 고르면 주차관리가 막습니다.
            </p>

            <div className="flex gap-2">
              <button
                onClick={() => setParkingFor(null)}
                className="flex-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200"
              >
                그만두기
              </button>
              <button
                onClick={() => void park()}
                disabled={!parkingFor.lot || !parkingFor.zone || !parkingFor.slot || acting !== null}
                className="flex-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {acting ? '세우는 중…' : '여기 세우기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/*
        차 한 대 — 눌러서 연다.

        권한이 있으면 여기서 다 한다(판매완료·출품·평가사·자리). 없으면 **보기
        전용**으로 열린다 — 단추를 감추는 게 아니라 "권한이 없다"고 적는다. 감추기만
        하면 왜 안 되는지 모르고, 모르면 대표님께 같은 걸 열 번 물어보게 된다.

        줄에 단추를 그대로 둔 까닭: 권한 있는 분이 스무 대를 훑으며 찍는 일이 있는데,
        그때마다 창을 열었다 닫으면 그게 더 느리다. 창은 한 대를 들여다보는 자리다.
      */}
      {detail && (
        <div
          className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-slate-900/40 px-4 py-8"
          onClick={() => setDetail(null)}
        >
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-base font-bold text-slate-900">
                  {detail.carNumber ?? <span className="text-slate-300">번호 미정</span>}
                </p>
                <p className="mt-0.5 truncate text-xs text-slate-500">{detail.title ?? '차명 미정'}</p>
              </div>
              <button
                onClick={() => setDetail(null)}
                className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X size={18} />
              </button>
            </div>

            {!canAct && (
              <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-[11px] font-medium text-slate-500">
                <Lock size={13} className="mt-px shrink-0" />
                보기 전용입니다. 고치시려면 대표님이나 사무장님께 <b>차량 수정 권한</b>을
                요청해 주세요 — 직원 설정에서 한 번에 넘기실 수 있습니다.
              </p>
            )}

            <div className="mt-3 flex gap-3">
              {detail.photo ? (
                <img
                  src={detail.photo}
                  alt=""
                  loading="lazy"
                  className="h-[72px] w-[104px] shrink-0 rounded-lg object-cover ring-1 ring-slate-200"
                />
              ) : (
                <div className="flex h-[72px] w-[104px] shrink-0 items-center justify-center rounded-lg bg-slate-50 text-[10px] text-slate-300 ring-1 ring-slate-200">
                  사진 없음
                </div>
              )}
              <dl className="grid min-w-0 flex-1 grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                {([
                  ['연식', detail.year ?? '-'],
                  ['주행', detail.mileage != null ? `${detail.mileage.toLocaleString()} km` : '-'],
                  ['연료', detail.fuel ?? '-'],
                  ['색상', detail.color ?? '-'],
                  ['가격', manWon(detail.price)],
                  ['담당자', detail.ownerName ?? '-'],
                ] as [string, string][]).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2">
                    <dt className="text-slate-400">{k}</dt>
                    <dd className="truncate font-semibold text-slate-700">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* 지금 어떤 상태인가 — 줄에서 보던 것을 한자리에 */}
            <div className="mt-3 space-y-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-[11px]">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">상태</span>
                <span className="font-semibold text-slate-700">{statusOf(detail)?.label ?? '-'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">상품화</span>
                <span className="font-semibold text-slate-700">
                  {detail.prep
                    ? `${detail.prep.done}/${detail.prep.total} · ${detail.prep.next ?? '끝'} · ${detail.prep.days}일째`
                    : '기록 없음'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">주차위치</span>
                <span className="font-semibold text-slate-700">{detail.parking?.where ?? '주차장에 없음'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">지금 자리</span>
                <span className="font-semibold text-slate-700">
                  {detail.work
                    ? [detail.work.placeLabel, detail.work.vendorName || null,
                       detail.work.awayDays != null ? `${detail.work.awayDays}일째` : null]
                        .filter(Boolean).join(' · ')
                    : '안 찍음'}
                </span>
              </div>
              {detail.memo && (
                <div className="flex justify-between gap-2">
                  <span className="shrink-0 text-slate-400">메모</span>
                  <span className="text-right font-medium text-slate-600">{detail.memo}</span>
                </div>
              )}
            </div>

            {canAct ? (
              <div className="mt-3 grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => { const r = detail; setDetail(null); setStamping({
                    row: r, place: r.work?.place ?? 'DENT',
                    vendorName: r.work?.vendorName ?? '', on: todayStr(), memo: r.work?.memo ?? '',
                  }); }}
                  disabled={!detail.carNumber}
                  className="flex items-center justify-center gap-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:opacity-40"
                >
                  <Truck size={13} /> 어디 있는지 찍기
                </button>

                <button
                  onClick={() => { const r = detail; setDetail(null); openPark(r); }}
                  disabled={!detail.carNumber || !!detail.parking}
                  title={detail.parking ? '이미 주차장에 있습니다' : undefined}
                  className="flex items-center justify-center gap-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:opacity-40"
                >
                  <MapPin size={13} /> 주차장에 세우기
                </button>

                {canInspect(detail) && (
                  <button
                    onClick={() => { const r = detail; setDetail(null); setInspecting({
                      carNumber: r.carNumber, carModel: r.title,
                      carOwner: r.ownerName, customerContact: r.ownerPhone,
                    }); }}
                    className="flex items-center justify-center gap-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500"
                  >
                    <Search size={13} /> 평가사 부르기
                  </button>
                )}

                {detail.kind === 'booking' && detail.status === 'COMPLETED' && detail.saleStatus !== 'LISTED' && (
                  <button
                    onClick={() => { const r = detail; setDetail(null); setListing({
                      row: r, price: '', contact: r.ownerPhone ?? '', year: r.year ?? '',
                    }); }}
                    className="flex items-center justify-center gap-1 rounded-xl bg-violet-600 px-3 py-2 text-xs font-bold text-white hover:bg-violet-500"
                  >
                    스마트옥션 출품
                  </button>
                )}

                {detail.kind === 'item' && (detail.status === 'active' || detail.status === 'pending' || detail.status === 'sold') && (
                  <button
                    onClick={() => { const r = detail; setDetail(null); void toggleSold(r); }}
                    className="flex items-center justify-center gap-1 rounded-xl bg-slate-700 px-3 py-2 text-xs font-bold text-white hover:bg-slate-600"
                  >
                    {detail.status === 'sold' ? '판매완료 되돌리기' : '판매완료'}
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-3 flex justify-end">
                <button
                  onClick={() => setDetail(null)}
                  className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200"
                >
                  닫기
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/*
        어디 보냈는지 찍는다.

        판금집에 차를 싣고 가는 사람과 그걸 적을 수 있는 사람이 다르면, 적는 일이
        하루 미뤄지고 미뤄진 동안은 아무도 그 차를 못 찾는다. 그래서 바꾸는 단추 중
        이것만 전 직원에게 연다(서버도 같은 기준이다).

        업체 이름은 거래처 관리에서 고르게 한다. 손으로 치면 "대산"·"대산판금"·
        "대산 판금집"이 섞여서, 나중에 "대산에 몇 대 갔나"를 셀 수가 없다.
      */}
      {stamping && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          onClick={() => setStamping(null)}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <p className="text-sm font-bold text-slate-800">지금 어디 있나요?</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {stamping.row.carNumber} · {stamping.row.title ?? '차명 미정'}
            </p>

            <div className="mt-3 grid grid-cols-3 gap-1.5">
              {Object.entries(WORK_PLACE_LABEL).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setStamping(v => (v ? { ...v, place: k, vendorName: k === 'SHOP' ? '' : v.vendorName } : v))}
                  className={`rounded-lg px-2 py-2 text-xs font-semibold transition-colors ${
                    stamping.place === k
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {stamping.place !== 'SHOP' && (
              <label className="mt-3 block">
                <span className="text-[11px] font-semibold text-slate-500">어느 집</span>
                <input
                  value={stamping.vendorName}
                  onChange={e => setStamping(v => (v ? { ...v, vendorName: e.target.value } : v))}
                  list="work-vendors"
                  placeholder="거래처 이름 — 예) 대산, KS"
                  className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
                />
                <datalist id="work-vendors">
                  {vendors.map(v => <option key={v.id} value={v.name}>{v.category}</option>)}
                </datalist>
              </label>
            )}

            <label className="mt-3 block">
              <span className="text-[11px] font-semibold text-slate-500">
                {stamping.place === 'SHOP' ? '돌아온 날' : '내보낸 날'}
              </span>
              <input
                type="date"
                value={stamping.on}
                onChange={e => setStamping(v => (v ? { ...v, on: e.target.value } : v))}
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <label className="mt-3 block">
              <span className="text-[11px] font-semibold text-slate-500">메모</span>
              <input
                value={stamping.memo}
                onChange={e => setStamping(v => (v ? { ...v, memo: e.target.value } : v))}
                placeholder="예) 뒷범퍼 판금, 금요일 찾기로"
                className="mt-1 w-full rounded-xl bg-slate-50 px-3 py-2 text-sm outline-none ring-1 ring-slate-200 focus:ring-indigo-400"
              />
            </label>

            <p className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              지금 자리만 적습니다. 몇 번 갔다 왔는지는 세지 않습니다 — 그건 매입 정산의
              상품화 비용이 이미 세고 있어서, 여기서 또 세면 두 숫자가 어긋납니다.
            </p>

            <div className="mt-3 flex gap-2">
              <button
                onClick={() => setStamping(null)}
                className="flex-1 rounded-xl bg-slate-100 px-3 py-2 text-xs font-bold text-slate-500 hover:bg-slate-200"
              >
                그만두기
              </button>
              <button
                onClick={() => void stamp()}
                disabled={acting !== null || (stamping.place !== 'SHOP' && !stamping.vendorName.trim())}
                className="flex-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {acting ? '적는 중…' : '찍기'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/*
        평가사 부르기 — 검차 관리·매입 관리에서 쓰던 창을 그대로 연다.

        여기서 창을 새로 그리지 않는다. 저 창은 주소로 갈 수 있는 평가사를 찾고,
        이미 맡긴 차인지 보고, 발주사 계정이 없으면 그 말을 해 준다. 베껴 쓰면
        그 셋 중 하나는 반드시 빠지고, 빠진 채로 접수만 된다.
      */}
      {inspecting && (
        <InspectionOrderModal
          seed={inspecting}
          onClose={() => setInspecting(null)}
          onOrdered={() => void load()}
        />
      )}

      {!loading && rows.length > 0 && (
        <p className="text-right text-[11px] text-slate-400">
          {period === 'all'
            ? '전체 기간'
            : period === 'recent'
              ? `카비어 건은 ${(data?.since ?? '').replace(/-/g, '.')} 이후${counts.ours > 0 ? ' · 차고는 서 있는 차 전부' : ''}`
              : `${periodLabel(period)} 에 들어온 차`}
        </p>
      )}
    </div>
  );
}

/**
 * 사업자등록번호 적는 칸 — 카비어 운영자에게만 보인다.
 *
 * 전에는 컨트롤 DB 에 UPDATE 를 치는 것이 유일한 길이었다. 상사를 열 때마다 사람이
 * SQL 을 쳐야 하는 자리는 언젠가 반드시 빠뜨리고, 빠뜨리면 화면이 통째로 비어서
 * "고장났다"로 돌아온다.
 */
function BizNumberEditor({ current, onSaved }: { current: string; onSaved: () => void }) {
  const [open, setOpen] = useState(!current);
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const digits = value.replace(/[^0-9]/g, '');

  const save = async () => {
    setSaving(true);
    setErr(null);
    try {
      await api('/carvior/shop-biz-number', { method: 'PATCH', body: { bizNumber: digits } });
      setOpen(false);
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <div className="flex items-center gap-2 text-[11px] text-slate-500">
        <span>
          사업자등록번호 <strong className="font-semibold text-slate-700">{current}</strong>
        </span>
        <button
          onClick={() => { setValue(current); setOpen(true); }}
          className="flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 font-semibold text-slate-500 hover:bg-slate-50"
        >
          <Pencil size={10} />
          바꾸기
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && digits.length === 10) void save(); }}
          placeholder="123-45-67890"
          inputMode="numeric"
          className="w-40 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-700 placeholder:text-slate-400"
        />
        <button
          onClick={() => void save()}
          disabled={saving || (digits.length !== 10 && digits.length !== 0)}
          className="flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
        >
          <Check size={12} />
          {digits.length === 0 && current ? '지우기' : '등록'}
        </button>
        {current && (
          <button
            onClick={() => { setOpen(false); setErr(null); }}
            className="rounded-lg px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-100"
          >
            취소
          </button>
        )}
        {/* 10자리를 안 채웠을 때 버튼이 왜 안 눌리는지 적어 준다 */}
        {digits.length > 0 && digits.length !== 10 && (
          <span className="text-[11px] text-slate-400">숫자 10자리 ({digits.length}/10)</span>
        )}
      </div>
      {err && <p className="text-[11px] font-semibold text-rose-600">{err}</p>}
    </div>
  );
}

/**
 * 한 줄에 한 대 — 상사에서 쓰시던 표와 같은 칸 차례.
 *
 * 차량번호 · 차종 · 주차위치 · 관리 · 담당자 · 사진 · 메모 · 상태 · 연식 · 주행 ·
 * 연료 · 미션 · 색상 · 가격. 값을 제목 밑에 겹쳐 쌓지 않고 칸마다 세로로 줄을
 * 세운다 — 같은 칸을 위아래로 훑어야 "주행 많은 차", "값 싼 차"가 눈에 띈다.
 *
 * 좁은 화면에서는 표를 통째로 옆으로 민다. 칸을 줄이면 상사에서 보던 자리가 사라진다.
 */
function ShopLine({
  row: r,
  canAct,
  busy,
  onSold,
  onList,
  onPark,
  onInspect,
  onStamp,
  onOpen,
  onParkingStatus,
}: {
  row: ShopRow;
  canAct: boolean;
  busy: boolean;
  onSold: () => void;
  onList: () => void;
  onPark: () => void;
  onInspect: () => void;
  onStamp: () => void;
  onOpen: () => void;
  onParkingStatus: (status: string) => void;
}) {
  const st = statusOf(r);

  /*
    사진이 없는 자리에 이유를 적는다.

    진단을 가야 사진이 생기는데, 취소된 건은 아무도 안 갔으니 사진이 있을 수가
    없다. 빈 네모만 두면 사진이 빠진 것처럼 보이고, 없는 사진을 찾으러 사람이 움직인다.
  */
  const noPhotoWhy =
    r.kind === 'booking' ? (r.hasReport ? '사진없음' : '진단전')
    : r.kind === 'ours' ? '사진첩 없음'
    : '사진없음';

  const td = 'px-2 py-1.5 align-middle';

  return (
    /*
      줄을 누르면 그 차를 들여다본다.

      칸 안의 단추(주차 상태 고르기·자리 찍기 같은 것)는 제 일을 해야 하므로 그 자리에서
      멈춘다 — 안 그러면 상태를 바꾸려다 창까지 같이 열린다.
    */
    <tr
      onClick={onOpen}
      className="cursor-pointer border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70"
    >
      {/* 매물인지 검차인지는 왼쪽 색 띠로 — 칸을 하나 더 쓰지 않는다 */}
      <td className={`${td} border-l-[3px] ${r.kind === 'item' ? 'border-l-indigo-500' : r.kind === 'booking' ? 'border-l-emerald-500' : 'border-l-amber-400'}`}>
        <span className="whitespace-nowrap text-xs font-bold text-slate-900">
          {r.carNumber ?? <span className="font-medium text-slate-300">번호 미정</span>}
        </span>
      </td>

      <td className={`${td} max-w-[220px]`}>
        <span className="flex items-center gap-1">
          <span className="truncate text-xs font-semibold text-slate-700">{r.title ?? '차명 미정'}</span>
          {r.hasReport && <ShieldCheck size={12} className="shrink-0 text-emerald-500" />}
        </span>
      </td>

      {/* 주차위치 — 비즈 주차관리에서 온다. 카비어는 이 값을 모른다 */}
      <td className={`${td} whitespace-nowrap`}>
        {r.parking ? (
          <span className="flex items-center gap-1 text-[11px] text-slate-600">
            <MapPin size={11} className="shrink-0 text-slate-400" />
            {r.parking.where}
          </span>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </td>

      {/* 관리 — 자리에 세우거나, 세워 둔 차의 상태를 바꾼다 */}
      <td className={`${td} whitespace-nowrap`} onClick={e => e.stopPropagation()}>
        {!canAct ? (
          <span className="text-[11px] text-slate-400">{r.parking?.status ?? '-'}</span>
        ) : r.parking ? (
          <select
            value={PARKING_STATUS_KEY[r.parking.status] ?? 'DISPLAY'}
            onChange={e => onParkingStatus(e.target.value)}
            disabled={busy}
            className="rounded bg-slate-50 px-1.5 py-1 text-[11px] text-slate-600 outline-none ring-1 ring-slate-200 focus:ring-indigo-400 disabled:opacity-40"
          >
            {Object.entries(PARKING_STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        ) : r.carNumber ? (
          <button
            onClick={onPark}
            disabled={busy}
            className="rounded px-1.5 py-1 text-[11px] font-semibold text-slate-400 ring-1 ring-slate-200 hover:text-indigo-600 hover:ring-indigo-300 disabled:opacity-40"
          >
            주차등록
          </button>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </td>

      <td className={`${td} whitespace-nowrap text-[11px] text-slate-600`}>{r.ownerName ?? '-'}</td>

      <td className={td}>
        <div className="h-[38px] w-[54px] overflow-hidden rounded bg-slate-100">
          {r.photo ? (
            <img src={r.photo} alt="" loading="lazy" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[9px] font-semibold text-slate-300">
              {noPhotoWhy}
            </div>
          )}
        </div>
      </td>

      {/* 차량·판매자 메모 — 검차는 언제 누가 가는지가 메모 자리다 */}
      <td className={`${td} max-w-[240px]`}>
        <span className="block truncate text-[11px] text-slate-400">
          {r.kind === 'booking'
            ? [r.visitAt ? `방문 ${String(r.visitAt).slice(0, 16).replace('T', ' ')}` : null, r.driver]
                .filter(Boolean)
                .join(' · ') || '-'
            : r.memo || '-'}
        </span>
      </td>

      <td className={`${td} whitespace-nowrap`}>
        <span className="flex items-center gap-1">
          {st ? (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${st.tone}`}>{st.label}</span>
          ) : (
            <span className="text-[11px] text-slate-300">-</span>
          )}
          {r.saleStatus === 'LISTED' && (
            <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-bold text-violet-600">출품</span>
          )}
        </span>
      </td>

      {/*
        상품화 — 넷 중 몇을 끝냈나.

        날짜를 네 칸 늘어놓지 않는다. 훑는 눈이 알고 싶은 것은 "끝났나 / 어디서
        멈췄나" 둘뿐이고, 날짜는 상품화 일정 화면이 들고 있다. 나흘을 넘긴 차는
        점을 붉게 — 늦은 차가 목록에서 저절로 튀어나와야 한다.
      */}
      <td className={`${td} whitespace-nowrap`}>
        {r.prep ? (
          <span
            className="flex items-center gap-1"
            title={`${r.prep.next ? `다음: ${r.prep.next}` : '끝'} · ${r.prep.days}일째`}
          >
            {Array.from({ length: r.prep.total }, (_, i) => (
              <span
                key={i}
                className={`h-1.5 w-1.5 rounded-full ${
                  i < r.prep!.done
                    ? r.prep!.late ? 'bg-rose-500' : 'bg-indigo-500'
                    : 'bg-slate-200'
                }`}
              />
            ))}
            <span className={`ml-0.5 text-[10px] font-semibold ${r.prep.late ? 'text-rose-500' : 'text-slate-400'}`}>
              {r.prep.next ?? '끝'}
            </span>
          </span>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </td>

      {/*
        지금 자리 — 판금집에 가 있는지, 공업사인지, 돌아왔는지.

        차를 싣고 가는 사람과 적는 사람이 다르면 적는 일이 하루 미뤄지고, 미뤄진
        동안은 아무도 그 차를 못 찾는다. 그래서 대표님이 그분께 **차량 수정 권한**을
        넘기실 수 있게 해 뒀다 — 전 직원에게 열어 두는 것과는 다르다.

        권한이 없으면 글자만 보인다. 찍으려면 줄을 눌러 창을 열어야 하는데, 거기에
        "권한이 없습니다"가 적혀 있다 — 단추만 감추면 왜 안 되는지 알 길이 없다.
      */}
      <td className={`${td} whitespace-nowrap`} onClick={e => e.stopPropagation()}>
        {r.carNumber && canAct ? (
          <button
            onClick={onStamp}
            title="지금 어디 있는지 찍기"
            className="flex items-center gap-1 rounded-lg px-1 py-0.5 hover:bg-slate-100"
          >
            {r.work ? (
              <>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  WORK_PLACE_TONE[r.work.place] ?? 'bg-slate-100 text-slate-500'
                }`}>
                  {r.work.placeLabel}
                </span>
                {r.work.away && (
                  <span className="text-[10px] text-slate-400">
                    {[r.work.vendorName, r.work.awayDays != null ? `${r.work.awayDays}일째` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </>
            ) : (
              <span className="flex items-center gap-0.5 text-[10px] font-semibold text-slate-300">
                <Truck size={11} /> 찍기
              </span>
            )}
          </button>
        ) : r.work ? (
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
            WORK_PLACE_TONE[r.work.place] ?? 'bg-slate-100 text-slate-500'
          }`}>
            {r.work.placeLabel}
          </span>
        ) : (
          <span className="text-[11px] text-slate-300">-</span>
        )}
      </td>

      <td className={`${td} whitespace-nowrap text-right text-[11px] text-slate-500`}>{r.year ?? '-'}</td>
      <td className={`${td} whitespace-nowrap text-right text-[11px] text-slate-500`}>
        {r.mileage != null ? r.mileage.toLocaleString() : '-'}
      </td>
      <td className={`${td} whitespace-nowrap text-[11px] text-slate-500`}>{r.fuel ?? '-'}</td>
      <td className={`${td} whitespace-nowrap text-[11px] text-slate-500`}>{r.transmission ?? '-'}</td>
      <td className={`${td} whitespace-nowrap text-[11px] text-slate-500`}>{r.color ?? '-'}</td>

      <td className={`${td} whitespace-nowrap text-right`}>
        {r.price == null ? (
          <span className="text-[11px] text-slate-300">미정</span>
        ) : (
          <span className="text-sm font-black text-indigo-600">{manWon(r.price)}</span>
        )}
      </td>

      <td className={`${td} whitespace-nowrap text-right text-[11px] text-slate-400`}>{shortDate(r.at)}</td>

      {/*
        단추는 그 줄에 뜻이 있을 때만 둔다. 매물은 판매완료(되돌리기), 진단 끝난
        검차는 스마트옥션 출품. 숨기기는 일부러 없다 — 전체매물에서 차가 사라지는
        일이라 상사에서 누를 자리가 아니다.
      */}
      {canAct && (
        <td className={`${td} whitespace-nowrap text-right`} onClick={e => e.stopPropagation()}>
          {r.kind === 'item' && (r.status === 'active' || r.status === 'pending' || r.status === 'sold') && (
            <button
              onClick={onSold}
              disabled={busy}
              className={`rounded px-2 py-1 text-[11px] font-bold transition-colors disabled:opacity-40 ${
                r.status === 'sold'
                  ? 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  : 'bg-slate-700 text-white hover:bg-slate-600'
              }`}
            >
              {busy ? '…' : r.status === 'sold' ? '되돌리기' : '판매완료'}
            </button>
          )}
          {canInspect(r) && (
            <button
              onClick={onInspect}
              className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-bold text-white transition-colors hover:bg-indigo-500"
            >
              평가사 부르기
            </button>
          )}
          {r.kind === 'booking' && r.status === 'COMPLETED' && (
            r.saleStatus === 'LISTED' ? (
              <span className="text-[11px] font-semibold text-violet-500">출품됨</span>
            ) : (
              <button
                onClick={onList}
                disabled={busy}
                className="rounded bg-violet-600 px-2 py-1 text-[11px] font-bold text-white transition-colors hover:bg-violet-500 disabled:opacity-40"
              >
                출품
              </button>
            )
          )}
        </td>
      )}
    </tr>
  );
}
