/**
 * 상사별 DB 라우팅 점검 — DB 없이 돈다.
 *
 *   npm run build && npm run check:routing
 *
 * 왜 있나: 쿼리 133곳을 안 고치려고 PrismaService 를 대리자로 바꿨다. 그 대리자가
 * 조용히 틀리면 **남의 상사 자료가 보인다** — 화면은 멀쩡해 보이고 tsc 도 통과한다.
 * 그래서 가장 위험한 이 한 조각만 떼어 내 사실로 확인한다.
 *
 * 테스트 틀(jest 등)을 들이지 않은 건 이 프로젝트에 아직 없어서다. 의존성을 늘리는
 * 것보다 노드로 그냥 도는 편이 낫다.
 */
// 대리자(createRoutingPrisma)만 떼어 내 시험한다. DB 없이 된다.
const { createRoutingPrisma } = require('../dist/prisma/prisma.service.js');
const { runForTenant } = require('../dist/tenants/tenant-context.js');

// 가짜 상사 DB 두 개 — 각자 자기 이름을 돌려준다.
const fake = (name) => ({
  name,
  notice: { findMany() { return Promise.resolve([`${name}의 공지`]); } },
  $transaction(fn) { return fn(this); },
  whoAmI() { return this.name; },   // this 가 제대로 묶였는지 보는 용도
});
const clients = { 1: fake('애니원'), 2: fake('두번째상사') };

const registry = {
  current() {
    const { requireTenantId } = require('../dist/tenants/tenant-context.js');
    return clients[requireTenantId()];
  },
};

const prisma = createRoutingPrisma(registry);
let pass = 0, fail = 0;
const check = (label, ok) => { ok ? pass++ : fail++; console.log(`${ok ? ' 통과' : '✗ 실패'}  ${label}`); };

(async () => {
  // ① 상사마다 다른 DB 로 간다
  const a = await runForTenant(1, () => prisma.notice.findMany());
  const b = await runForTenant(2, () => prisma.notice.findMany());
  check('1번 요청 → 애니원 DB', a[0] === '애니원의 공지');
  check('2번 요청 → 두번째상사 DB', b[0] === '두번째상사의 공지');

  // ② 메서드의 this 가 원래 주인에게 묶였나 ($transaction 이 이것 때문에 깨진다)
  check('메서드 this 묶임', runForTenant(2, () => prisma.whoAmI()) === '두번째상사');
  const tx = await runForTenant(1, () => prisma.$transaction(async (t) => t.notice.findMany()));
  check('$transaction 통과', tx[0] === '애니원의 공지');

  // ③ Nest 가 읽어 보는 이름들은 상사를 묻지 않는다 (이게 깨지면 서버가 뜨다 죽는다)
  check('onModuleInit → undefined (상사 안 물음)', prisma.onModuleInit === undefined);
  check('then → undefined (Promise 로 오해 안 받음)', prisma.then === undefined);
  check('심볼 → undefined', prisma[Symbol.toStringTag] === undefined);

  // ④ 상사 없이 쿼리하면 조용히 넘어가지 않고 던진다
  let threw = false;
  try { prisma.notice.findMany(); } catch { threw = true; }
  check('상사 없이 쿼리 → 던진다 (1번으로 조용히 안 감)', threw);

  // ⑤ 중첩: 안쪽 runForTenant 가 이긴다
  const nested = await runForTenant(1, () => runForTenant(2, () => prisma.notice.findMany()));
  check('중첩 시 안쪽 상사가 이긴다', nested[0] === '두번째상사의 공지');

  console.log(`\n통과 ${pass} / 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
