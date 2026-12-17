/**
 * 사업자등록번호 — 숫자만 남기고, 국세청 검증식으로 오타를 잡는다.
 *
 * 왜 열 자리 세는 것만으로는 모자란가. 이 번호는 **상사를 가리키는 열쇠**다
 * (Tenant.carviorBizNumber ↔ carvior User.businessNumber). 한 자리를 잘못 적으면
 * 상사는 정상으로 열리고, 몇 주 뒤에 직원분이 카카오로 들어오려다 소속이 안 붙는다.
 * 그때는 아무도 "번호 오타" 를 의심하지 않는다 — 신청서는 이미 승인돼 있고 화면에는
 * "신청이 올라갔습니다" 만 떠 있기 때문이다. 적는 자리에서 잡는 수밖에 없다.
 *
 * 검증식은 국세청 규칙 그대로다. 앞 아홉 자리에 가중치를 곱해 더하고, 아홉째 자리는
 * ×5 한 뒤 십의 자리를 한 번 더 더한다. 그 합의 10 보수가 끝자리와 같아야 한다.
 */
const WEIGHTS = [1, 3, 7, 1, 3, 7, 1, 3, 5];

/** 숫자만 남긴다. `000-00-00000` 과 `0000000000` 을 같게 본다. */
export function digitsOf(raw: string | undefined | null): string {
  return (raw ?? '').replace(/[^0-9]/g, '');
}

/** 국세청 검증식을 통과하는 열 자리인가. */
export function isValidBizNumber(raw: string | undefined | null): boolean {
  const d = digitsOf(raw);
  if (d.length !== 10) return false;
  // 0000000000 은 검증식을 통과한다(합이 0, 보수도 0). 실제로 없는 번호인데,
  // 급할 때 0 을 눌러 채우는 값이기도 하다 — 식보다 먼저 쳐 낸다.
  if (/^0+$/.test(d)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(d[i]) * WEIGHTS[i];
  sum += Math.floor((Number(d[8]) * 5) / 10);

  return (10 - (sum % 10)) % 10 === Number(d[9]);
}

/** `000-00-00000` 꼴로 보기 좋게. 열 자리가 아니면 받은 글자를 그대로 돌려준다. */
export function formatBizNumber(raw: string | undefined | null): string {
  const d = digitsOf(raw);
  if (d.length !== 10) return raw ?? '';
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}
