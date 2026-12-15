#!/usr/bin/env node
/*
  이미 열려 있는 상사에 카비어 검차 열쇠를 받아 넣는다.

  새로 여는 상사는 "상사 열기" 버튼이 알아서 한다(tenant-provisioner 의 ⑥단계).
  이 스크립트는 **그 전에 열린 상사** 용이다 — 애니원처럼 .env 열쇠로 돌던 상사를
  자기 열쇠로 옮길 때, 또는 발급은 됐는데 저장 직전에 끊겼을 때.

      node scripts/issue-carvior-keys.js                      # 상사별 상태만 본다
      node scripts/issue-carvior-keys.js --tenant 1 --apply   # 발급받아 넣는다
      node scripts/issue-carvior-keys.js --tenant 1 --rotate --apply  # 강제 재발급

  필요한 .env 두 개:
    CARVIOR_PARTNER_ADMIN_KEY  carvior 의 STORE_ITEMS_INTERNAL_KEY 와 같은 값
    BIZ_SECRET_KEY             받은 시크릿을 싸서 넣을 열쇠(아무 긴 문자열)

  ⚠ 시크릿은 발급 응답에서 **한 번만** 나온다. 저쪽은 bcrypt 해시만 갖는다.
    그래서 이미 발급된 코드에 --apply 를 하면 재발급(rotate)으로 돈다 — 그 상사가
    쓰던 **옛 시크릿은 그 순간 무효가 된다.** .env 로 돌던 상사라면 .env 값도 죽으니
    이 스크립트를 돌린 뒤에는 DB 값으로만 돌아간다(그게 목적이다).
*/
const { join, resolve } = require('node:path');

const SERVER_ROOT = resolve(__dirname, '..');
require('dotenv').config({ path: join(SERVER_ROOT, '.env') });

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const ROTATE = argv.includes('--rotate');

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
}
const TENANT = flag('--tenant');

const CONTROL_URL = process.env.CONTROL_DATABASE_URL || process.env.DATABASE_URL;
const ADMIN_KEY = (process.env.CARVIOR_PARTNER_ADMIN_KEY || '').trim();
const BASE_URL = process.env.CARVIOR_BASE_URL || 'https://carvior.store';

if (!CONTROL_URL) {
  console.error('DATABASE_URL 이 없습니다. server/.env 를 확인해 주세요.');
  process.exit(1);
}

/*
  암호화는 서버와 **같은 방식**이어야 한다(common/secret.util.ts). 여기에 베껴 적는 건
  내키지 않지만, ts 를 이 스크립트에서 불러오려면 빌드에 묶이고 빌드가 밀리면 조용히
  옛 방식으로 싼다 — 그쪽이 더 나쁘다. 형식 표식 'v1' 이 둘을 묶어 준다.
*/
const { createCipheriv, createHash, randomBytes } = require('node:crypto');
function encryptSecret(plain) {
  const raw = (process.env.BIZ_SECRET_KEY || '').trim();
  if (!raw) throw new Error('BIZ_SECRET_KEY 가 없습니다.');
  const key = createHash('sha256').update(raw).digest();
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

async function issue(code, name) {
  const headers = { 'Content-Type': 'application/json', 'x-internal-key': ADMIN_KEY };

  if (!ROTATE) {
    const res = await fetch(`${BASE_URL}/api/v1/partner-api/admin/clients`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, name }),
    });
    if (res.ok) return { ...(await res.json()), how: '신규 발급' };
    if (res.status !== 409) {
      throw new Error(`발급 거절 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    console.log(`   (이미 발급된 코드라 재발급으로 돌립니다 — 옛 시크릿은 무효가 됩니다)`);
  }

  const res = await fetch(`${BASE_URL}/api/v1/partner-api/admin/clients/${code}/rotate`, {
    method: 'POST',
    headers,
  });
  if (!res.ok) throw new Error(`재발급 거절 ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { ...(await res.json()), how: '재발급' };
}

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const control = new PrismaClient({ datasources: { db: { url: CONTROL_URL } } });

  try {
    const tenants = await control.tenant.findMany({
      select: { id: true, code: true, name: true, active: true, carviorClientId: true },
      orderBy: { id: 'asc' },
    });

    if (!TENANT) {
      console.log('지금 상태 (받으려면 --tenant <번호> --apply):\n');
      for (const t of tenants) {
        const mark = t.carviorClientId ? `✅ ${t.carviorClientId}` : '❌ 없음 (.env 열쇠로 돌거나 막혀 있음)';
        console.log(`▶ ${t.id}번 ${t.code} (${t.name})${t.active ? '' : ' [닫힘]'}\n   검차 열쇠: ${mark}\n`);
      }
      console.log(`카비어 주소: ${BASE_URL}`);
      console.log(`CARVIOR_PARTNER_ADMIN_KEY: ${ADMIN_KEY ? '있음' : '❌ 없음'}`);
      console.log(`BIZ_SECRET_KEY: ${(process.env.BIZ_SECRET_KEY || '').trim() ? '있음' : '❌ 없음'}`);
      return;
    }

    const tenant = tenants.find(t => String(t.id) === String(TENANT));
    if (!tenant) {
      console.error(`${TENANT}번 상사가 없습니다.`);
      process.exitCode = 1;
      return;
    }
    if (!ADMIN_KEY) {
      console.error('CARVIOR_PARTNER_ADMIN_KEY 가 없습니다 (carvior 의 STORE_ITEMS_INTERNAL_KEY 와 같은 값).');
      process.exitCode = 1;
      return;
    }
    if (!(process.env.BIZ_SECRET_KEY || '').trim()) {
      console.error('BIZ_SECRET_KEY 가 없습니다. 받은 시크릿을 저장할 수 없습니다.');
      process.exitCode = 1;
      return;
    }
    if (tenant.carviorClientId && !ROTATE) {
      console.log(`${tenant.code} 에는 이미 열쇠가 있습니다 (${tenant.carviorClientId}).`);
      console.log('바꾸려면 --rotate 를 붙이세요 — 쓰던 시크릿은 그 순간 무효가 됩니다.');
      return;
    }

    console.log(`▶ ${tenant.id}번 ${tenant.code} (${tenant.name})`);
    console.log(`   카비어: ${BASE_URL}`);
    if (!APPLY) {
      console.log('\n지금은 보기만 했습니다. 실제로 받으려면 --apply 를 붙이세요.');
      return;
    }

    const issued = await issue(tenant.code, tenant.name);
    await control.tenant.update({
      where: { id: tenant.id },
      data: {
        carviorClientId: issued.clientId,
        carviorClientSecret: encryptSecret(issued.clientSecret),
      },
    });

    console.log(`\n${issued.how} 완료 — clientId ${issued.clientId}`);
    if (issued.partnerAccountCreated) console.log('발주사 계정도 새로 만들었습니다.');
    else if (issued.partnerAccountReady === false) {
      console.log('⚠ 발주사 계정이 없습니다 — 접수는 되지만 자동배정·평가사 알림이 안 됩니다.');
      if (issued.hint) console.log(`   ${issued.hint}`);
    }
    console.log('\n서버를 재시작하면(또는 바로) 그 상사의 검차 메뉴가 열립니다.');
  } finally {
    await control.$disconnect();
  }
}

main().catch(e => {
  console.error(e.message || e);
  process.exit(1);
});
