#!/usr/bin/env node
/*
  로그인 색인(LoginDirectory)에 빠진 줄을 채운다.

  왜 필요한가 — 상사가 **하나뿐인 동안**에는 색인이 없어도 로그인이 된다. 어느 상사
  사람인지 물어볼 것도 없이 그 하나로 치기 때문이다(auth.service 의 soleTenantId 되돌이).
  그러다 두 번째 상사가 열리는 순간 그 되돌이가 닫힌다 — 그게 설계대로다. 아무 상사나
  골라 주면 남의 자료를 보여주게 되니까.

  문제는 그때 **색인에 없는 사람이 통째로 못 들어오게 된다**는 것이다. 색인은 로그인에
  성공할 때마다 스스로 채워지는데(indexLogin), 그건 "그 사이에 한 번이라도 들어온 사람"
  얘기다. 한 달째 안 들어온 분, 휴가 중인 분, 계정만 받아 두고 아직 안 쓴 분은 색인이
  비어 있고, 둘째 상사를 여는 날 그분들이 동시에 막힌다. 그것도 막힌 쪽은 "비밀번호가
  틀렸습니다"만 보게 되어서 원인을 못 찾는다.

  그래서 **둘째 상사를 열기 전에** 한 번 돌려서 미리 채워 둔다.

      node scripts/backfill-login-index.js          # 보기만 한다(기본)
      node scripts/backfill-login-index.js --apply  # 실제로 채운다

  같은 아이디가 두 상사에 있으면 채우지 않고 알려만 준다. 색인은 아이디가 열쇠라
  (주소를 하나로 쓰기 때문에) 둘 중 하나만 들어갈 수 있는데, 어느 쪽인지는 사람이
  정해야 한다. 조용히 한쪽을 골라 주면 다른 쪽이 영영 못 들어온다.
*/
const { join, resolve } = require('node:path');

const SERVER_ROOT = resolve(__dirname, '..');
require('dotenv').config({ path: join(SERVER_ROOT, '.env') });

const APPLY = process.argv.includes('--apply');

const MAIN_URL = process.env.DATABASE_URL;
const CONTROL_URL = process.env.CONTROL_DATABASE_URL || MAIN_URL;
if (!MAIN_URL) {
  console.error('DATABASE_URL 이 없습니다. server/.env 를 확인해 주세요.');
  process.exit(1);
}

/*
  ⚠ src/tenants/tenant-client.registry.ts 의 urlFor() 와 **같은 규칙**이어야 한다.
  ⚠ new URL() 로 만들었다가 다시 문자열로 뽑지 않는다 — 비밀번호에 기호가 섞여 있으면
    다시 뽑을 때 인코딩이 바뀌어 접속이 조용히 깨진다.
*/
function urlFor(dbName) {
  const q = MAIN_URL.indexOf('?');
  const head = q >= 0 ? MAIN_URL.slice(0, q) : MAIN_URL;
  const tail = q >= 0 ? MAIN_URL.slice(q) : '';
  return head.slice(0, head.lastIndexOf('/') + 1) + dbName + tail;
}

/** 직원 한 줄이 어떤 열쇠로 들어오는가 — auth.service 의 authKey 와 같은 모양이어야 한다. */
function authKeyOf(e) {
  if (e.loginId) return `local:${e.loginId}`;
  if (e.provider && e.providerId) return `${e.provider}:${e.providerId}`;
  return null; // 로그인 수단이 없는 줄(연락처만 올려둔 사람 등)
}

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const control = new PrismaClient({ datasources: { db: { url: CONTROL_URL } } });

  const tenants = await control.tenant.findMany({
    where: { active: true },
    select: { id: true, code: true, name: true, dbName: true },
    orderBy: { id: 'asc' },
  });

  if (tenants.length === 0) {
    console.log('열려 있는 상사가 없습니다.');
    await control.$disconnect();
    return;
  }

  console.log(APPLY ? '색인을 채웁니다.\n' : '지금은 보기만 합니다(채우려면 --apply).\n');

  /** authKey → 그 열쇠를 쓰겠다는 상사들. 둘 이상이면 사람이 골라야 한다. */
  const claims = new Map();
  let noLogin = 0;

  for (const t of tenants) {
    if (!t.dbName) {
      console.log(`▶ ${t.id}번 ${t.code}: dbName 이 비어 있습니다 — 건너뜁니다.`);
      continue;
    }
    const db = new PrismaClient({ datasources: { db: { url: urlFor(t.dbName) } } });
    try {
      const employees = await db.employee.findMany({
        where: { active: true },
        select: { id: true, name: true, loginId: true, provider: true, providerId: true },
      });
      let usable = 0;
      for (const e of employees) {
        const key = authKeyOf(e);
        if (!key) {
          noLogin += 1;
          continue;
        }
        usable += 1;
        if (!claims.has(key)) claims.set(key, []);
        claims.get(key).push({ tenantId: t.id, code: t.code, employeeId: e.id, name: e.name });
      }
      console.log(`▶ ${t.id}번 ${t.code} (${t.dbName}): 재직 ${employees.length}명, 로그인 수단 있는 사람 ${usable}명`);
    } finally {
      await db.$disconnect();
    }
  }

  // 이미 들어 있는 줄은 건드리지 않는다 — 누가 어느 상사인지는 색인이 정답이다.
  const existing = new Set(
    (await control.loginDirectory.findMany({ select: { authKey: true } })).map((r) => r.authKey),
  );

  const toWrite = [];
  const clashes = [];
  for (const [key, owners] of claims) {
    if (owners.length > 1) {
      clashes.push({ key, owners });
      continue;
    }
    if (existing.has(key)) continue;
    toWrite.push({ key, ...owners[0] });
  }

  console.log(`\n이미 색인에 있는 줄: ${existing.size}개`);
  console.log(`채워야 할 줄: ${toWrite.length}개`);
  if (noLogin) console.log(`로그인 수단이 없어 건너뛴 직원: ${noLogin}명 (색인에 올릴 게 없습니다)`);

  if (clashes.length) {
    console.log(`\n⚠ 같은 아이디를 두 상사가 씁니다 — 채우지 않았습니다. 사람이 정해 주셔야 합니다:`);
    for (const c of clashes) {
      console.log(`   ${c.key}`);
      for (const o of c.owners) console.log(`      ${o.tenantId}번 ${o.code} — ${o.name}`);
    }
    console.log('   (아이디는 전 상사를 통틀어 유일해야 합니다. 한쪽 아이디를 바꿔 주세요)');
  }

  if (!APPLY) {
    if (toWrite.length) console.log('\n채우려면: node scripts/backfill-login-index.js --apply');
    await control.$disconnect();
    // 손봐야 할 충돌이 있으면 0 이 아닌 값으로 끝낸다 — 배포 중에 묻히지 않게.
    process.exit(clashes.length ? 1 : 0);
  }

  let done = 0;
  for (const w of toWrite) {
    try {
      await control.loginDirectory.upsert({
        where: { authKey: w.key },
        create: { authKey: w.key, tenantId: w.tenantId, employeeId: w.employeeId },
        update: { tenantId: w.tenantId, employeeId: w.employeeId },
      });
      done += 1;
    } catch (e) {
      console.error(`   ${w.key} 실패: ${e.message}`);
    }
  }
  console.log(`\n${done}개 채웠습니다.`);
  await control.$disconnect();
  process.exit(clashes.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
