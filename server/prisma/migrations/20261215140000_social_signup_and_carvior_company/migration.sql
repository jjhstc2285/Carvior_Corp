-- 상사에 "carvior 소속명"을 적어 둔다.
--
-- carvior.store 에서 딜러 신청을 하신 분은 그때 상호(companyName)를 적으셨다.
-- 그 글자와 이 칸이 같으면 같은 상사 사람으로 본다.
--
-- ⚠ 이 칸은 **카비어 운영자만** 적는다. 상사 대표님이 직접 적게 두면, 남의 상호를
--   적어 넣고 그 상사로 들어오는 사람을 받아 버릴 수 있다. 상사를 열 때 같이 정한다.
ALTER TABLE `Tenant` ADD COLUMN `carviorCompany` VARCHAR(80) NULL;
CREATE INDEX `Tenant_carviorCompany_idx` ON `Tenant`(`carviorCompany`);

-- 가입 신청을 소셜 계정으로도 받는다.
--
-- 지금까지는 아이디·비밀번호를 만들어 신청하는 길뿐이었다. carvior 계정이 이미
-- 있는 분께 아이디를 또 만들게 하는 건 이유 없는 일이라, 카카오로 들어오시면
-- 이름·연락처·소속이 채워진 신청이 올라가게 한다. 그래서 둘 다 없을 수 있다.
ALTER TABLE `SignupRequest` MODIFY `loginId` VARCHAR(191) NULL;
ALTER TABLE `SignupRequest` MODIFY `passwordHash` VARCHAR(191) NULL;
ALTER TABLE `SignupRequest` ADD COLUMN `provider` ENUM('KAKAO', 'NAVER', 'LOCAL') NULL;
ALTER TABLE `SignupRequest` ADD COLUMN `providerId` VARCHAR(191) NULL;

-- 어느 소속으로 들어온 신청인지 — 대표님이 화면에서 보고 판단하신다.
ALTER TABLE `SignupRequest` ADD COLUMN `carviorCompany` VARCHAR(80) NULL;

-- 같은 소셜 계정으로 두 번 신청해 두 줄이 쌓이지 않게.
CREATE UNIQUE INDEX `SignupRequest_provider_providerId_key` ON `SignupRequest`(`provider`, `providerId`);
