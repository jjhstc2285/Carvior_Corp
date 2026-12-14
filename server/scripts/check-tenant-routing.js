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
const fs = require('fs');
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

  checkTimersAreWrapped();
  checkRedisKeysAreTenantScoped();

  console.log(`\n통과 ${pass} / 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();

/**
 * 감싸지 않은 주기 작업이 남아 있나 — 소스를 훑어서 본다.
 *
 * 왜 이게 필요한가: 처음에 setInterval 만 찾고 **setTimeout 으로 도는 첫 바퀴를 빠뜨렸다.**
 * 그래서 배포하고 20초 뒤에 "상사가 정해지지 않았다"로 터졌다. 타입 검사도 빌드도
 * 이런 건 안 잡아준다 — 돌려 봐야 알고, 돌려 보는 곳이 운영이면 늦다.
 */
function checkTimersAreWrapped() {
  const path = require("path");
  const root = path.join(__dirname, "..", "src");
  const bad = [];

  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!name.endsWith(".ts")) continue;
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        // setTimeout/setInterval 이 곧바로 this.무언가() 를 부르는데 상사를 안 깔았다
        if (/set(Timeout|Interval)\(\(\) => (void )?this\./.test(line) && !line.includes("runForAnyone") && !line.includes("runForTenant")) {
          bad.push(path.relative(root, full) + ":" + (i + 1));
        }
      });
    }
  })(root);

  if (bad.length === 0) { pass++; console.log(" 통과  감싸지 않은 주기 작업 없음"); return; }
  fail++;
  console.log("✗ 실패  상사를 안 깔고 도는 주기 작업:");
  for (const b of bad) console.log("          " + b);
}

/**
 * 레디스 열쇠에 상사가 들어 있나.
 *
 * **캐시는 DB 바깥이라 라우팅 대리자가 안 닿는다.** 상사마다 DB 를 갈라 놓고도
 * `employees:list` 한 열쇠를 같이 쓰고 있어서, 2번 상사가 명단을 처음 열면 애니원 직원
 * 명단이 그대로 나왔다 — DB 를 가른 뜻이 통째로 없어지는 자리인데 화면은 멀쩡해 보인다.
 *
 * 그래서 레디스에 쓰는 열쇠는 상사 번호를 끼거나(`...:t${id}`), 상사와 무관한 값임이
 * 드러나야 한다(아이피별 신청 제한처럼). 아래 목록에 없는 새 열쇠가 생기면 여기서 걸린다.
 */
function checkRedisKeysAreTenantScoped() {
  const path = require("path");
  const root = path.join(__dirname, "..", "src");
  const bad = [];

  // 상사와 상관없는 열쇠 — 여기 적어 두면 봐준다. 적을 때 왜 괜찮은지 같이 적을 것.
  const TENANT_FREE = [
    "owner-signup:ip:", // 아이피별 신청 횟수 — 로그인 전이라 상사가 없는 게 맞다
  ];

  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) { walk(full); continue; }
      if (!name.endsWith(".ts") || name === "redis.service.ts") continue;
      const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        // redis.get('...') / redis.set(`...`) 처럼 열쇠를 글자로 박은 자리
        const m = line.match(/redis(\.client)?\.(get|set|setex|del|incr|exists)\(\s*['"`]([^'"`]+)/);
        if (!m) return;
        const key = m[3];
        if (key.includes("${") || TENANT_FREE.some((k) => key.startsWith(k))) return;
        bad.push(path.relative(root, full) + ":" + (i + 1) + "  " + key);
      });
    }
  })(root);

  if (bad.length === 0) { pass++; console.log(" 통과  상사 안 가리는 레디스 열쇠 없음"); return; }
  fail++;
  console.log("✗ 실패  상사를 안 가리는 레디스 열쇠(남의 상사 자료가 캐시로 샌다):");
  for (const b of bad) console.log("          " + b);
}
