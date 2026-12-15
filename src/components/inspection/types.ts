/**
 * 검차 한 건.
 *
 * 카비어가 파트너 API 로 내보내는 모양 그대로다(`GET /partner-api/{상사}/inspections`).
 * 상태 글자(statusLabel)는 저쪽이 만들어 준 것을 그대로 쓴다 — 여기서 또 매핑하면
 * 두 군데가 어긋나고, 저쪽이 상태를 하나 늘리는 날 우리 화면만 빈칸이 된다.
 */
export interface Inspection {
  id: number;
  carNumber: string;
  carModel: string | null;
  /** PENDING / ASSIGNED / CONFIRMED / COMPLETED / CANCELLED */
  status: string;
  statusLabel: string;
  preferredDateTime: string | null;
  /** 배정된 평가사 이름. 배정 전이면 없다 */
  assignedDriverName: string | null;
  /** 이름만으로는 동명이인을 못 가린다 — 평가사별 기록은 이 번호로 묶는다 */
  assignedDriverId?: string | null;
  dealerName: string | null;
  mileage: number | null;
  /** 진단이 끝나고 리포트가 올라오면 생긴다 */
  reportUrl: string | null;
  createdAt: string;
  updatedAt?: string;

  /*
    아래는 상사 화면을 그리려고 저쪽에 더 달라고 한 칸들이다.
    옛 배포의 카비어는 안 보내 주므로 전부 선택 — 없으면 그 줄만 빠진다.
  */
  address?: string | null;
  detailAddress?: string | null;
  lat?: number | null;
  lng?: number | null;
  contact?: string | null;
  additionalMemo?: string | null;
  requestType?: 'PURCHASE_ESCORT' | 'REMOTE_INSPECTION' | null;
  billingAmount?: number | null;
  cancelledBySelf?: boolean;

  /** 명의이전 자동차등록증 — 올린 사진과, 누구에게 언제 보냈는지 */
  transferredRegistrationUrl?: string | null;
  registrationSentToDealerAt?: string | null;
  registrationSentToCustomerAt?: string | null;

  /** 전 상사 보기(카비어 운영자)에서만 붙는다 — 어느 상사 건인지 */
  shopCode?: string;
  shopName?: string;
}

/**
 * 전 상사를 가로질러 받아 온 것.
 *
 * 열쇠를 아직 안 받은 상사가 섞여 있는 게 정상이라, 하나 실패했다고 전부 안 보여
 * 주지 않는다. 대신 어디가 실패했는지 같이 와야 한다 — 조용히 빠지면
 * "왜 저 상사만 없지"를 아무도 못 푼다.
 */
export interface AllOf<T> {
  rows: T[];
  failed: { code: string; name: string; reason: string }[];
}

/** 이 건에 보낼 수 있는 평가사. 연락처는 저쪽이 안 보낸다. */
export interface Driver {
  id: string;
  name: string;
  tier: string | null;
  /** 차가 있는 곳에서 몇 km. 좌표가 없으면 null */
  km: number | null;
  isActive: boolean;
  /** 위치가 최근 것인지 — 오래된 위치로 거리를 믿으면 안 된다 */
  locationFresh: boolean;
  regionMatch: boolean;
  /** 지도에 찍을 위치. 위치가 오래된 사람은 저쪽이 아예 null 로 보낸다 */
  lat?: number | null;
  lng?: number | null;
}

/** 진행 단계 — 가로 네 칸으로 그린다. 취소는 단계가 아니라 끝이라서 여기 없다. */
export const STEPS: { key: string; label: string; hint: string }[] = [
  { key: 'PENDING', label: '접수', hint: '평가사를 찾는 중입니다' },
  { key: 'ASSIGNED', label: '평가사 배정', hint: '갈 사람이 정해졌습니다' },
  { key: 'CONFIRMED', label: '방문 확정', hint: '시간까지 맞췄습니다' },
  { key: 'COMPLETED', label: '진단 완료', hint: '리포트가 올라옵니다' },
];

export function stepIndex(status: string): number {
  const i = STEPS.findIndex(s => s.key === status);
  return i < 0 ? 0 : i;
}

/** 상태 칩 색 — 글자는 저쪽 것, 색만 여기서 고른다. */
export function statusTone(status: string): string {
  if (status === 'COMPLETED') return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
  if (status === 'CANCELLED') return 'bg-slate-100 text-slate-500 ring-slate-200';
  if (status === 'PENDING') return 'bg-amber-50 text-amber-700 ring-amber-200';
  return 'bg-indigo-50 text-indigo-700 ring-indigo-200';
}

/** "2026-12-20 14:00" 과 ISO 둘 다 온다. 둘 다 앞 16 글자가 쓸 만하다. */
export function dateTimeParts(value: string | null | undefined): { date: string; time: string } {
  if (!value) return { date: '-', time: '' };
  const v = value.replace('T', ' ');
  return { date: v.slice(0, 10), time: v.slice(11, 16) };
}

export function shortDateTime(value: string | null | undefined): string {
  const { date, time } = dateTimeParts(value);
  if (date === '-') return '-';
  return `${date.slice(5)} ${time}`.trim();
}

/** 오늘(현지) 날짜 yyyy-mm-dd */
export function todayKey(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function won(n: number | null | undefined): string {
  if (n == null) return '-';
  return `${n.toLocaleString('ko-KR')}원`;
}

/**
 * 이미 열어 본 리포트 번호.
 *
 * "새 리포트 N건"을 세려면 어디까지 봤는지 알아야 하는데, 저쪽에는 그걸 적어 둘
 * 자리가 없다. 사람마다 다른 값이라 서버에 둘 것도 아니어서 이 브라우저에만 적는다.
 */
const SEEN_KEY = 'carvior-biz-seen-reports';

export function readSeen(): Set<number> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    return new Set((JSON.parse(raw) as number[]).filter(n => typeof n === 'number'));
  } catch {
    return new Set();
  }
}

export function markSeen(id: number): Set<number> {
  const next = readSeen();
  next.add(id);
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...next]));
  } catch {
    /* 저장이 막혀 있어도(사생활 보호 모드 등) 화면은 돌아야 한다 */
  }
  return next;
}


/** 우리 DB 에 둔 서류 한 장(성능점검기록부 등). */
export interface LocalDoc {
  id: string;
  kind: string;
  url: string;
  originalName: string;
  createdAt: string;
  uploadedBy?: { name: string } | null;
}

/** 검차를 맡긴 우리 직원. 카비어에서 바로 접수한 건은 없다. */
export interface Orderer {
  id: string;
  name: string;
  position: string;
  department: string | null;
}

/** 한 건에 대해 우리 쪽이 들고 있는 것 — 서랍이 한 번에 받아 온다. */
export interface LocalInfo {
  documents: LocalDoc[];
  orderedBy: Orderer | null;
  /** 이 건에 적어 둔 문제 제기. 없으면 null */
  claim?: Claim | null;
}

/** 고객이 리포트 화면에서 남긴 후기. 우리는 읽기만 한다. */
export interface Review {
  id: number;
  bookingId: number;
  driverId: string | null;
  driverName: string | null;
  carNumber: string | null;
  rating: number;
  comment: string | null;
  createdAt: string;
  shopCode?: string;
  shopName?: string;
}

/** 과진단·오진단 같은 문제 제기. 우리 DB 에만 있다. */
export interface Claim {
  id: string;
  bookingId: number;
  carNumber: string;
  driverId: string | null;
  driverName: string | null;
  kind: string;
  note: string;
  createdAt: string;
  createdBy?: { name: string; position: string } | null;
  shopCode?: string;
  shopName?: string;
}

/** 우리 건에서 빼 둔 평가사. */
export interface Excluded {
  id: string;
  driverId: string;
  driverName: string;
  reason: string;
  createdAt: string;
  createdBy?: { name: string } | null;
  shopCode?: string;
  shopName?: string;
}

/** 문제 제기 종류 — 글자는 한 곳에서만 정한다. */
export const CLAIM_KINDS: { key: string; label: string; hint: string }[] = [
  { key: 'OVER', label: '과진단', hint: '없는 하자를 있다고 했거나 과하게 잡았습니다' },
  { key: 'WRONG', label: '오진단', hint: '있는 하자를 놓쳤거나 잘못 봤습니다' },
  { key: 'LATE', label: '지연', hint: '늦게 왔거나 리포트가 늦었습니다' },
  { key: 'ATTITUDE', label: '응대', hint: '고객·직원 응대에 문제가 있었습니다' },
  { key: 'ETC', label: '기타', hint: '' },
];

export function claimLabel(kind: string): string {
  return CLAIM_KINDS.find(k => k.key === kind)?.label ?? kind;
}