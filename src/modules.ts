export type ModuleKey =
  | 'home'
  | 'notice'
  | 'attendance'
  | 'workLog'
  | 'approval'
  | 'consultation'
  | 'settlement'
  | 'parking'
  | 'vehicle'
  | 'inspection'
  | 'shopItems'
  | 'ad'
  | 'purchaseIntake'
  | 'stockFinance'
  | 'vendor'
  | 'cleaning'
  | 'chat';

/**
 * 켠 모듈에 따라 같이 켜지는 것 — 서버 `tenant.const.ts` 의 DERIVED 와 같은 표다.
 *
 * 서버에도 있는데 왜 여기도 두나. 서버 것은 **로그인 응답을 만들 때** 붙는다.
 * 이미 로그인해 둔 사람의 세션에는 옛 목록이 그대로라, 배포만 하면 메뉴가 뜰 줄
 * 알았는데 "없는데요"가 돌아온다 — 다시 로그인하기 전까지. 보이는 쪽은 여기서도
 * 파생시켜 기다릴 일을 없앤다.
 *
 * 막는 쪽(권한)은 서버가 한다. 여기는 메뉴를 그릴지 말지만 정한다.
 */
const DERIVED: Partial<Record<ModuleKey, ModuleKey[]>> = {
  inspection: ['shopItems'],
};

/** 세션에 박힌 모듈 목록에 따라 켜지는 것을 더한다. 목록 자체가 없으면(옛 세션) 그대로 둔다. */
export function withDerived(modules: string[] | undefined): string[] | undefined {
  if (!modules) return modules;
  const on = new Set(modules);
  for (const [key, extras] of Object.entries(DERIVED)) {
    if (!on.has(key)) continue;
    for (const extra of extras ?? []) on.add(extra);
  }
  return [...on];
}
