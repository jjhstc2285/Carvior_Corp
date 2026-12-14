import { randomInt } from 'node:crypto';

/**
 * 전화로 불러 줄 임시 비밀번호.
 *
 * 헷갈리는 글자(l·1·I·O·0)를 뺐다 — 전화로 주고받는 값이라 "영문 엘이요, 숫자 일이요"를
 * 확인하는 순간 열 번에 한 번은 못 들어온다. 그래서 길이로 벌충한다(10자).
 *
 * 어디에도 저장하지 않는다. 해시만 남기고, 평문은 그걸 만든 응답 한 번에만 실려 나간다.
 */
export function makeTempPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 10; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}
