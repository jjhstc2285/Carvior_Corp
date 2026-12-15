-- 카비어가 심어 둔 공지 — 상사에서 고치거나 지울 수 없다.
--
-- 제품을 쓰는 데 꼭 알아야 하는 안내(검차를 어디서 부르는지 같은)를 상사 관리자가
-- 실수로 지우면, 새로 온 직원은 그 길을 영영 모른다. 지우는 길만 막는다.
ALTER TABLE `Notice` ADD COLUMN `locked` BOOLEAN NOT NULL DEFAULT false;

-- 카비어가 심은 글에는 쓴 사람이 없다. 상사 직원 아무나를 적으면 그건 거짓말이고,
-- 그 직원이 퇴사하면(RESTRICT) 지우지도 못한다.
--
-- MySQL 은 외래키가 걸린 칸의 NULL 허용을 그대로 못 바꾼다 — 떼고, 고치고, 다시 건다.
ALTER TABLE `Notice` DROP FOREIGN KEY `Notice_authorId_fkey`;
ALTER TABLE `Notice` MODIFY `authorId` VARCHAR(191) NULL;
ALTER TABLE `Notice` ADD CONSTRAINT `Notice_authorId_fkey`
  FOREIGN KEY (`authorId`) REFERENCES `Employee`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
