import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * DB 에 남겨야 하는 비밀값을 싸고 푼다.
 *
 * 왜 필요한가 — 상사마다 카비어 파트너 시크릿을 들고 있어야 하는데(.env 는 한 벌뿐이라
 * 두 번째 상사부터 못 쓴다), 그걸 평문으로 넣어 두면 DB 백업 하나가 그대로 전 상사의
 * 카비어 접근 권한이 된다. 시크릿은 저쪽에서도 해시로만 갖고 있어서(bcrypt) 우리가
 * 잃어버리면 재발급밖에 길이 없다 — 즉 우리는 **되돌릴 수 있게** 보관해야 한다.
 * 그래서 해시가 아니라 암호화다.
 *
 * AES-256-GCM 을 쓴다. 푸는 쪽에서 내용이 바뀌었는지까지 같이 확인해 준다 —
 * 누가 DB 에서 글자를 바꿔치기하면 엉뚱한 값이 조용히 나오는 게 아니라 터진다.
 *
 * 열쇠는 `BIZ_SECRET_KEY`(.env). 길이를 맞추라고 요구하지 않고 sha256 으로 32바이트를
 * 만들어 쓴다 — 사람이 적는 값에 길이 규칙을 붙이면 결국 짧은 값을 넣고 서버가 안 뜬다.
 *
 * ⚠ 열쇠를 바꾸면 **이미 싸 둔 값은 못 푼다.** 바꿔야 하면 재발급이 답이다
 *   (carvior 쪽 POST /v1/partner-api/admin/clients/:code/rotate).
 */

/** 싼 값임을 알아보는 표식 + 형식 번호. 나중에 방식을 바꿔도 옛 값을 가려낼 수 있다. */
const PREFIX = 'v1';

function keyOf(): Buffer {
  const raw = (process.env.BIZ_SECRET_KEY ?? '').trim();
  if (!raw) {
    throw new Error(
      'BIZ_SECRET_KEY 가 없습니다. server/.env 에 아무 긴 문자열이나 한 줄 넣어 주세요 ' +
        '(예: openssl rand -hex 24). 이 값이 바뀌면 이미 저장된 비밀값은 못 풉니다.',
    );
  }
  return createHash('sha256').update(raw).digest();
}

/** 열쇠가 준비됐는지 — 없으면 기능만 꺼두고 서버는 뜨게 하려고 따로 둔다. */
export function secretsEnabled(): boolean {
  return (process.env.BIZ_SECRET_KEY ?? '').trim().length > 0;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), body.toString('base64url')].join('.');
}

export function decryptSecret(packed: string): string {
  const [version, iv, tag, body] = packed.split('.');
  if (version !== PREFIX || !iv || !tag || !body) {
    throw new Error('저장된 비밀값의 형식이 아닙니다. 재발급이 필요합니다.');
  }
  const decipher = createDecipheriv('aes-256-gcm', keyOf(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
}
