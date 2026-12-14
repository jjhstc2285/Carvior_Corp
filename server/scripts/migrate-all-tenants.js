#!/usr/bin/env node
/*
  상사마다 갈린 DB 에 마이그레이션을 돌린다.

  왜 필요한가 — `prisma migrate deploy` 는 DATABASE_URL 이 가리키는 DB 하나만 본다.
  상사별로 DB 가 갈려 있으니, 그대로 두면 새 컬럼이 1번 상사에만 생기고 나머지 상사는
  배포 직후부터 "Unknown column" 으로 전부 터진다. 그것도 **다음 배포 때**가 아니라
  그 상사가 그 화면을 처음 여는 순간에 터져서, 원인을 찾는 데 한참 걸린다.

  deploy.sh 가 기본 마이그레이션 바로 뒤에 이걸 부른다.

      node scripts/migrate-all-tenants.js

  한 곳이라도 실패하면 0 이 아닌 값으로 끝난다 — 배포를 거기서 멈추기 위해서다.
  반쯤 올라간 상태로 서버를 재시작하는 것보다 멈춰 있는 게 눈에 띈다.
*/
const { execFileSync } = require('node:child_process');
const { join, resolve } = require('node:path');

const SERVER_ROOT = resolve(__dirname, '..');
require('dotenv').config({ path: join(SERVER_ROOT, '.env') });

const MAIN_URL = process.env.DATABASE_URL;
const CONTROL_URL = process.env.CONTROL_DATABASE_URL || MAIN_URL;
if (!MAIN_URL) {
  console.error('DATABASE_URL 이 없습니다. server/.env 를 확인해 주세요.');
  process.exit(1);
}

/*
  URL 에서 DB 이름 자리만 갈아끼운다.

  ⚠ src/tenants/tenant-client.registry.ts 의 urlFor() 와 **같은 규칙**이어야 한다.
    (여기는 빌드 전에도 돌아야 해서 dist 를 못 읽는다 — 그래서 8줄이 겹친다)
  ⚠ new URL() 로 만들었다가 다시 문자열로 뽑지 않는다. 비밀번호에 기호가 섞여 있으면
    다시 뽑을 때 인코딩이 바뀌어 접속이 조용히 깨진다.
*/
function urlFor(dbName) {
  const q = MAIN_URL.indexOf('?');
  const head = q >= 0 ? MAIN_URL.slice(0, q) : MAIN_URL;
  const tail = q >= 0 ? MAIN_URL.slice(q) : '';
  return head.slice(0, head.lastIndexOf('/') + 1) + dbName + tail;
}

function dbNameOf(url) {
  const q = url.indexOf('?');
  const head = q >= 0 ? url.slice(0, q) : url;
  return head.slice(head.lastIndexOf('/') + 1);
}

async function main() {
  const { PrismaClient } = require('@prisma/client');
  const control = new PrismaClient({ datasources: { db: { url: CONTROL_URL } } });

  let tenants;
  try {
    tenants = await control.tenant.findMany({
      select: { id: true, code: true, dbName: true },
      orderBy: { id: 'asc' },
    });
  } finally {
    await control.$disconnect();
  }

  // 1번(애니원)은 DATABASE_URL 이 가리키는 그 DB 라 방금 deploy.sh 가 이미 돌렸다.
  const mainDb = dbNameOf(MAIN_URL);
  const todo = tenants.filter((t) => t.dbName && t.dbName !== mainDb);

  if (todo.length === 0) {
    console.log('따로 마이그레이션할 상사 DB 가 없습니다.');
    return;
  }

  const cli = join(SERVER_ROOT, 'node_modules', 'prisma', 'build', 'index.js');
  const schema = join(SERVER_ROOT, 'prisma', 'schema.prisma');
  const failed = [];

  for (const t of todo) {
    process.stdout.write(`▶ ${t.id}번 ${t.code} (${t.dbName}) … `);
    try {
      execFileSync(process.execPath, [cli, 'migrate', 'deploy', '--schema', schema], {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATABASE_URL: urlFor(t.dbName), PRISMA_HIDE_UPDATE_MESSAGE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      console.log('완료');
    } catch (e) {
      console.log('실패');
      console.error(String(e.stderr || e.stdout || e.message).trim());
      failed.push(`${t.id}번 ${t.code}`);
    }
  }

  if (failed.length) {
    console.error(`\n마이그레이션 실패: ${failed.join(', ')}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
