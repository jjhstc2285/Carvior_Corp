/**
 * 상사(테넌트)마다 켜고 끄는 모듈.
 *
 * 프론트 `src/modules.ts`의 ModuleKey와 **같은 값**이어야 한다. 한쪽에만 키를 더하면
 * 메뉴는 뜨는데 권한이 없거나(또는 그 반대) 하는 식으로 조용히 어긋난다.
 */

/** 1번 상사가 쓰는 전부 */
export const ALL_MODULES = [
  'home',
  'notice',
  'attendance',
  'workLog',
  'approval',
  'consultation',
  'settlement',
  'parking',
  'vehicle',
  'inspection',
  'shopItems',
  'ad',
  'purchaseIntake',
  'stockFinance',
  'vendor',
  'cleaning',
  'chat',
] as const;

/**
 * 신규 상사에게 주는 v1 — 사람·일정·소통만.
 *
 * 정산·매입·급여는 **일부러 뺐다.** 양식이 상사마다 달라서(1번 상사 정산식은
 * brokerageProfit 등 네 함수에 박혀 있다) 두 번째 상사부터 "우리 시트지는 다른데요"가
 * 반드시 나온다. 무료로 주는 제품에 그 요구가 붙으면 수익 없이 개발만 하게 되고,
 * 돈 계산이 한 번 틀리면 상사는 프로그램을 통째로 버린다.
 *
 * 주차장·세차·판금 인보이스·광고비 등은 1번 상사 단지와 거래처에 맞춰 만든 것이라
 * 다른 상사에서는 그대로 쓸 수 없다.
 */
export const V1_MODULES = [
  'home',
  'notice',
  'attendance',
  'workLog',
  'approval',
  'consultation',
  'chat',
  'vehicle',
  /*
    검차는 v1 에 넣는다 — 상사는 전부 딜러고, 딜러가 이 제품에서 바라는 건
    결국 차를 대신 봐 주는 것이다. 무료로 주는 관리 기능과 달리 여기는
    돈이 들어오는 자리이기도 하다.

    아직 발주사 계정이 없는 상사는 메뉴는 보이되 현황이
    "카비어 검차 연동이 열려 있지 않습니다" 로 막힌다 — 비어 보이는 것보다
    무엇을 요청하면 되는지 적혀 있는 편이 낫다.
  */
  'inspection',
  /*
    상사매물도 v1 에 넣는다 — 검차와 한 몸이다. 직원이 carvior.store 앱에서 올린 차는
    검차 관리(발주사 코드로 긁는다)에 영영 안 뜨고, 그걸 모아 보는 자리가 여기뿐이다.
    사업자등록번호가 아직 없는 상사는 메뉴는 보이되 "번호가 등록돼 있지 않습니다"로 막힌다.
  */
  'shopItems',
] as const;

export const V1_MODULES_CSV = V1_MODULES.join(',');

/**
 * 따라 켜지는 모듈 — 켠 모듈이 있으면 같이 켠다.
 *
 * 왜 이게 필요한가. modules 는 상사마다 DB 에 쉼표 글자로 박혀 있어서, 모듈을 새로
 * 만들 때마다 상사 수만큼 UPDATE 를 쳐야 메뉴가 뜬다. 한 번 잊으면 "만들었는데 안
 * 보인다"가 되고, 그 상사만 조용히 빠진 채로 몇 주가 간다.
 *
 * 따로 끌 이유가 없는 짝만 여기 넣는다. 상사매물은 검차와 한 몸이다 — 검차를 쓰는
 * 상사가 "직원이 올린 차는 보기 싫다"고 할 일이 없다.
 */
const DERIVED: Record<string, readonly string[]> = {
  inspection: ['shopItems'],
};

/** DB에 쉼표로 저장된 값을 배열로. 모르는 키는 버린다(프론트에 없는 메뉴를 켜봐야 빈 화면이다) */
export function parseModules(csv: string | null | undefined): string[] {
  const known = new Set<string>(ALL_MODULES);
  const on = new Set(
    (csv ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => known.has(s)),
  );
  for (const [key, extras] of Object.entries(DERIVED)) {
    if (!on.has(key)) continue;
    for (const extra of extras) if (known.has(extra)) on.add(extra);
  }
  return [...on];
}
