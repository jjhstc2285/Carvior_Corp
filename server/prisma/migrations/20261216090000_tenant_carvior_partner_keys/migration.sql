-- 상사마다 카비어 파트너 열쇠를 따로 들고 있게 한다.
--
-- .env 의 CARVIOR_CLIENT_ID/SECRET 은 한 벌뿐이라, 두 번째 상사가 열리면 첫 상사의
-- 열쇠로 카비어를 부르게 된다(남의 검차 목록이 보이고 진단비가 남의 앞으로 올라간다).
-- 시크릿은 AES-256-GCM 으로 싸서 넣는다 — 해시가 아니라 암호화다(저쪽은 bcrypt 해시만
-- 갖고 있어서 우리가 못 풀면 재발급밖에 길이 없다).
--
-- 기존 상사(애니원)는 비워 둔다. 비어 있으면 .env 값을 그대로 쓰도록 해 두어서
-- 지금 돌아가는 것이 끊기지 않는다.
ALTER TABLE `Tenant`
  ADD COLUMN `carviorClientId` VARCHAR(80) NULL,
  ADD COLUMN `carviorClientSecret` TEXT NULL;
