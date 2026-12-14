#!/usr/bin/env node
/*
  상사 여는 길이 이 서버에서 실제로 뚫리는지 확인한다.

      cd ~/carvior-biz/server && npm run check:provision

  왜 필요한가 — 승인 버튼이 하는 일 중 둘은 **돌려 봐야만** 아는 것이다.
    ① MySQL 계정에 `biz_t%` DB 를 만들 권한이 실제로 있는가.
       (Prisma 의 raw 질의는 prepared statement 로 나가는데, MySQL 은 CREATE DATABASE 를
        그 길로 안 받아줄 수 있다. 막히면 prisma migrate 가 대신 만드는 두 번째 길로 간다 —
        여기서 어느 길이 뚫렸는지 찍어 준다)
    ② 빈 DB 에 마이그레이션 140개가 처음부터 끝까지 도는가.

  tsc 도 빌드도 이건 안 잡아준다. 운영에서 대표님 전화를 받으며 알아내는 것보다,
  여기서 1~2분 걸려 알아내는 편이 낫다.

  ⚠ 시험용 DB(biz_t9999)를 만들었다가 **지운다.** 상사 명단(Tenant)은 건드리지 않는다 —
    진짜 상사 DB 와 이름이 겹칠 수 없는 번호를 쓴다(상사 9999번은 없다).
*/
const { execFileSync } = require('node:child_process');
const { join, resolve } = require('node:path');

const SERVER_ROOT = resolve(__dirname, '..');
require('dotenv').config({ path: join(SERVER_ROOT, '.env') });

const MAIN_URL = process.env.DATABASE_URL;
const CONTROL_URL = process.env.CONTROL_DATABASE_URL || MAIN_URL;
const TEST_DB = 'biz_t9999';

if (!MAIN_URL) {
  console.error('DATABASE_URL 이 없습니다. server/.env 를 확인해 주세요.');
  process.exit(1);
}

function urlFor(dbName) {
  const q = MAIN_URL.indexOf('?');
  const head = q >= 0 ? MAIN_URL.slice(0, q) : MAIN_URL;
  const tail = q >= 0 ? MAIN_URL.slice(q) : '';
  return head.slice(0, head.lastIndexOf('/') + 1) + dbName + tail;
}

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const control = new PrismaClient({ datasources: { db: { url: CONTROL_URL } } });
  let madeIt = false;

  try {
    // 전에 돌리다 만 것이 남아 있으면 치우고 시작한다.
    await dropTestDb(control);

    console.log(`▶ ① ${TEST_DB} 만들기 (Prisma 로 직접)`);
    let directPath = true;
    try {
      await control.$executeRawUnsafe(
        `CREATE DATABASE \`${TEST_DB}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      );
      madeIt = true;
      console.log('   통과 — Prisma 로 DB 를 만들 수 있습니다.');
    } catch (e) {
      directPath = false;
      console.log(`   막힘 — ${String(e.message).split('\n')[0]}`);
      console.log('   → prisma migrate 가 대신 만드는 두 번째 길로 확인합니다.');
    }

    console.log(`▶ ② ${TEST_DB} 에 마이그레이션 돌리기 (1~2분)`);
    const started = Date.now();
    execFileSync(
      process.execPath,
      [
        join(SERVER_ROOT, 'node_modules', 'prisma', 'build', 'index.js'),
        'migrate',
        'deploy',
        '--schema',
        join(SERVER_ROOT, 'prisma', 'schema.prisma'),
      ],
      {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATABASE_URL: urlFor(TEST_DB), PRISMA_HIDE_UPDATE_MESSAGE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    madeIt = true;
    console.log(`   통과 — ${Math.round((Date.now() - started) / 1000)}초`);

    console.log('▶ ③ 표와 문자셋 확인');
    const [meta] = await control.$queryRawUnsafe(
      'SELECT DEFAULT_CHARACTER_SET_NAME AS charset FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
      TEST_DB,
    );
    const [{ n }] = await control.$queryRawUnsafe(
      'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
      TEST_DB,
    );
    const tables = Number(n);
    if (!meta) throw new Error('DB 가 만들어지지 않았습니다.');
    if (meta.charset !== 'utf8mb4') throw new Error(`문자셋이 ${meta.charset} 입니다 — 한글이 깨집니다.`);
    if (tables < 50) throw new Error(`표가 ${tables}개뿐입니다 — 마이그레이션이 덜 돌았습니다.`);
    console.log(`   통과 — 표 ${tables}개, 문자셋 ${meta.charset}`);

    console.log(`\n상사를 열 수 있습니다. (DB 만들기: ${directPath ? 'Prisma 로 직접' : 'prisma migrate 가 대신'})`);
  } finally {
    await dropTestDb(control, madeIt);
    await control.$disconnect();
  }
}

/** 시험용 DB 치우기. 이름을 못 박아 둬서 다른 DB 를 지울 길이 없다. */
async function dropTestDb(control, announce = false) {
  if (announce) console.log(`▶ ${TEST_DB} 치우기`);
  try {
    await control.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    if (announce) console.log('   완료');
  } catch (e) {
    console.error(`   ⚠ ${TEST_DB} 를 못 지웠습니다. 손으로 지워 주세요: DROP DATABASE \`${TEST_DB}\`;`);
    console.error(`     ${String(e.message).split('\n')[0]}`);
  }
}

main().catch((e) => {
  console.error('\n실패:', String(e.stderr || e.message).trim().slice(-800));
  process.exit(1);
});
