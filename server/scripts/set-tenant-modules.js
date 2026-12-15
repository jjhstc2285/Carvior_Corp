#!/usr/bin/env node
/*
  상사의 켜 둔 모듈(Tenant.modules)을 고친다.

  왜 스크립트인가 — 모듈을 고치는 화면도 API 도 아직 없다. 그런데 코드에 모듈을 하나
  더해도(ALL_MODULES·V1_MODULES) **이미 열려 있는 상사의 DB 값은 그대로다.** 신규 상사만
  새 모듈을 받고, 1번 상사는 메뉴에 안 뜬다. 그걸 손 SQL 로 때우면 쉼표 자리를 틀리거나
  모르는 키를 넣어서(parseModules 가 조용히 버린다) "넣었는데 안 뜬다"가 된다.

      node scripts/set-tenant-modules.js                          # 지금 상태만 본다
      node scripts/set-tenant-modules.js --tenant 1 --add inspection --apply
      node scripts/set-tenant-modules.js --tenant 1 --remove parking --apply
      node scripts/set-tenant-modules.js --tenant 1 --all --apply   # 전 모듈 켜기

  --apply 없이는 아무것도 안 바꾼다. 바뀐 뒤에는 그 상사 분들이 **다시 로그인**해야
  메뉴가 바뀐다 — modules 는 로그인 응답에 실려 나간다.
*/
const { join, resolve } = require('node:path');

const SERVER_ROOT = resolve(__dirname, '..');
require('dotenv').config({ path: join(SERVER_ROOT, '.env') });

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const SET_ALL = argv.includes('--all');

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
}
const TENANT = flag('--tenant');
const ADD = (flag('--add') ?? '').split(',').map(s => s.trim()).filter(Boolean);
const REMOVE = (flag('--remove') ?? '').split(',').map(s => s.trim()).filter(Boolean);

const MAIN_URL = process.env.DATABASE_URL;
const CONTROL_URL = process.env.CONTROL_DATABASE_URL || MAIN_URL;
if (!MAIN_URL) {
  console.error('DATABASE_URL 이 없습니다. server/.env 를 확인해 주세요.');
  process.exit(1);
}

/*
  아는 모듈 목록은 src/tenants/tenant.const.ts 가 진짜다 — 여기에 베껴 적으면 모듈을
  더할 때마다 두 군데를 고쳐야 하고, 한쪽을 잊으면 이 스크립트가 멀쩡한 키를 거절한다.

  ⚠ dist 를 먼저 읽으면 안 된다. 빌드가 한 번이라도 밀려 있으면 **낡은 목록**을 들고
    와서, 방금 코드에 더한 모듈을 "모르는 키" 라고 거절한다 — 처음에 그렇게 짰다가
    inspection 을 거절당했다. ts 글자를 긁는 쪽이 늘 맞다(배포본에도 src 가 있다).
*/
function knownModules() {
  const src = require('node:fs').readFileSync(
    join(SERVER_ROOT, 'src', 'tenants', 'tenant.const.ts'),
    'utf8',
  );
  const block = src.slice(src.indexOf('export const ALL_MODULES'));
  const keys = [...block.slice(0, block.indexOf(']')).matchAll(/'([a-zA-Z]+)'/g)].map(m => m[1]);
  if (keys.length === 0) {
    throw new Error('tenant.const.ts 에서 ALL_MODULES 를 읽지 못했습니다 — 형태가 바뀐 것 같습니다.');
  }
  return keys;
}

async function main() {
  const KNOWN = knownModules();
  const { PrismaClient } = require('@prisma/client');
  const control = new PrismaClient({ datasources: { db: { url: CONTROL_URL } } });

  try {
    const tenants = await control.tenant.findMany({
      select: { id: true, code: true, name: true, modules: true, active: true },
      orderBy: { id: 'asc' },
    });

    if (!TENANT) {
      console.log('지금 상태 (고치려면 --tenant <번호> 와 --apply):\n');
      for (const t of tenants) {
        const on = (t.modules ?? '').split(',').map(s => s.trim()).filter(Boolean);
        const unknown = on.filter(k => !KNOWN.includes(k));
        console.log(`▶ ${t.id}번 ${t.code} (${t.name})${t.active ? '' : ' [닫힘]'}`);
        console.log(`   켜짐 ${on.length}개: ${on.join(', ') || '(없음)'}`);
        console.log(`   꺼짐: ${KNOWN.filter(k => !on.includes(k)).join(', ') || '(없음)'}`);
        if (unknown.length) console.log(`   ⚠ 모르는 키(화면에선 버려짐): ${unknown.join(', ')}`);
        console.log('');
      }
      return;
    }

    const tenant = tenants.find(t => String(t.id) === String(TENANT));
    if (!tenant) {
      console.error(`${TENANT}번 상사가 없습니다.`);
      process.exitCode = 1;
      return;
    }

    const bad = [...ADD, ...REMOVE].filter(k => !KNOWN.includes(k));
    if (bad.length) {
      console.error(`모르는 모듈 키입니다: ${bad.join(', ')}`);
      console.error(`쓸 수 있는 키: ${KNOWN.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    if (!SET_ALL && ADD.length === 0 && REMOVE.length === 0) {
      console.error('--add / --remove / --all 중 하나는 있어야 합니다.');
      process.exitCode = 1;
      return;
    }

    const before = (tenant.modules ?? '').split(',').map(s => s.trim()).filter(Boolean);
    /*
      차례는 ALL_MODULES 를 따른다 — 사람이 손으로 붙여 온 값은 차례가 제각각이라
      무엇이 바뀌었는지 눈으로 못 쫓는다. 모르는 키는 여기서 떨어져 나간다(원래
      화면에서도 버려지던 값이다).
    */
    const target = SET_ALL
      ? [...KNOWN]
      : KNOWN.filter(k => (before.includes(k) || ADD.includes(k)) && !REMOVE.includes(k));

    const addedNow = target.filter(k => !before.includes(k));
    const removedNow = before.filter(k => !target.includes(k));

    console.log(`▶ ${tenant.id}번 ${tenant.code} (${tenant.name})`);
    console.log(`   전: ${before.join(', ') || '(없음)'}`);
    console.log(`   후: ${target.join(', ')}`);
    console.log(`   더함: ${addedNow.join(', ') || '(없음)'}`);
    console.log(`   뺌:   ${removedNow.join(', ') || '(없음)'}`);

    if (addedNow.length === 0 && removedNow.length === 0) {
      console.log('\n바뀌는 것이 없습니다.');
      return;
    }
    if (!APPLY) {
      console.log('\n지금은 보기만 했습니다. 실제로 고치려면 --apply 를 붙이세요.');
      return;
    }

    await control.tenant.update({ where: { id: tenant.id }, data: { modules: target.join(',') } });
    console.log('\n고쳤습니다. 그 상사 분들이 **다시 로그인**해야 메뉴가 바뀝니다.');
  } finally {
    await control.$disconnect();
  }
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
