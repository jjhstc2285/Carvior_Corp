-- 상사별 DB 분리를 위한 밑작업. **이 마이그레이션만으로는 동작이 바뀌지 않는다.**
--
-- 칸만 만들어 두고, 실제로 연결을 가르는 것은 다음 단계다.

-- ① 이 상사의 자료가 어느 DB 에 있는가.
--
-- 규칙으로 깎지 않고 칸으로 둔 이유: 1번(애니원)은 이 시스템이 원래 쓰던 DB 라 이름이
-- `biz_t0001` 꼴이 아니다. 규칙으로 만들면 1번만 예외가 되고, 예외는 반드시 어딘가에서
-- 빠진다. 적어 두면 예외가 없다.
ALTER TABLE `Tenant`
  ADD COLUMN `dbName` VARCHAR(64) NOT NULL DEFAULT '';

-- 1번은 지금 이 마이그레이션이 돌고 있는 DB 가 곧 자기 DB 다.
UPDATE `Tenant` SET `dbName` = DATABASE() WHERE `dbName` = '';

-- ② 로그인 색인 — "이 로그인 수단은 어느 상사 사람인가".
--
-- 왜 필요한가: 상사마다 DB 가 갈리면, 아이디와 비밀번호만 받은 로그인 요청은 어느 DB 를
-- 뒤져야 할지 모른다. 그렇다고 상사마다 주소(서브도메인)를 주면 상사를 열 때마다
-- DNS·인증서 작업이 붙어서 "승인하면 바로 쓴다"가 안 된다. 주소는 하나로 두고
-- 여기서 상사를 찾는다.
--
-- ⚠ 열쇠가 loginId 가 아니라 authKey 인 이유 — 로그인 길이 **둘**이다.
--      아이디·비번   → `local:<loginId>`
--      카카오·네이버 → `KAKAO:<providerId>` / `NAVER:<providerId>`
--   아이디만 담으면 소셜로 들어오는 사람이 통째로 빠진다.
--
-- ⚠ 그 대가로 **아이디는 전 상사를 통틀어 유일**해야 한다(PRIMARY KEY).
--   두 상사가 둘 다 'admin' 을 쓸 수 없다.
--
-- ⚠ 이 표는 길잡이일 뿐 권한의 근거가 아니다. 여기서 상사를 찾은 뒤에도 직원은 그 상사
--   DB 에서 다시 읽고, 없으면 거절한다 — 색인이 낡아도 남의 자료가 열리지 않게.
CREATE TABLE `LoginDirectory` (
  `authKey`    VARCHAR(191) NOT NULL,
  `tenantId`   INT NOT NULL,
  `employeeId` VARCHAR(191) NOT NULL,
  `createdAt`  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`  DATETIME(3) NOT NULL,
  PRIMARY KEY (`authKey`),
  INDEX `LoginDirectory_tenantId_idx` (`tenantId`),
  INDEX `LoginDirectory_employeeId_idx` (`employeeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 지금 있는 직원을 1번 상사로 채워 넣는다. 아직 아무도 이 표를 읽지 않지만, 비어 있는
-- 채로 두면 다음 단계에서 애니원 전원이 로그인을 못 한다.

-- 아이디·비번으로 들어오는 사람
INSERT INTO `LoginDirectory` (`authKey`, `tenantId`, `employeeId`, `createdAt`, `updatedAt`)
SELECT CONCAT('local:', `loginId`), `tenantId`, `id`, NOW(3), NOW(3)
FROM `Employee`
WHERE `loginId` IS NOT NULL AND `loginId` <> '';

-- 카카오·네이버로 들어오는 사람
INSERT INTO `LoginDirectory` (`authKey`, `tenantId`, `employeeId`, `createdAt`, `updatedAt`)
SELECT CONCAT(`provider`, ':', `providerId`), `tenantId`, `id`, NOW(3), NOW(3)
FROM `Employee`
WHERE `provider` IS NOT NULL AND `providerId` IS NOT NULL AND `providerId` <> '';
