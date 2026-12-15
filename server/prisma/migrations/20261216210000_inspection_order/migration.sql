-- 검차를 맡긴 사람이 우리 직원 중 누구인지.
--
-- 카비어는 신청자를 글자 한 줄(dealerName)로만 들고 있다. 접수할 때 적어 보낸 이름이
-- 그대로 남는 것이라 동명이인이나 오타가 나면 누군지 알 수 없고 직급도 안 나온다.
-- 누른 사람의 직원 번호를 우리 쪽에 적어 둔다.
CREATE TABLE `InspectionOrder` (
  `id`          VARCHAR(191) NOT NULL,
  `bookingId`   INTEGER      NOT NULL,
  `carNumber`   VARCHAR(20)  NOT NULL,
  `orderedById` VARCHAR(191) NOT NULL,
  `createdAt`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `InspectionOrder_bookingId_key`(`bookingId`),
  INDEX `InspectionOrder_orderedById_idx`(`orderedById`),
  INDEX `InspectionOrder_carNumber_idx`(`carNumber`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `InspectionOrder`
  ADD CONSTRAINT `InspectionOrder_orderedById_fkey`
  FOREIGN KEY (`orderedById`) REFERENCES `Employee`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
