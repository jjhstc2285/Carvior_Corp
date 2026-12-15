-- 검차 건에 붙는 서류 — 지금은 법정 성능점검기록부.
--
-- 왜 카비어가 아니라 상사 DB 에 두나. 성능·상태점검기록부는 상사 자료다. 성능점검업체가
-- 발급해 주고 상사가 차를 팔 때 매물에 올리는 서류로, 카비어(검차)가 만들지도 쓰지도
-- 않는다. 카비어 쪽에 두면 남의 운영 DB 에 상사 서류가 쌓이고, 연동이 끊기면 상사가
-- 자기 서류를 못 찾는다.
CREATE TABLE `InspectionDocument` (
  `id`           VARCHAR(191) NOT NULL,
  `bookingId`    INTEGER      NOT NULL,
  `kind`         VARCHAR(20)  NOT NULL DEFAULT 'PERFORMANCE',
  `carNumber`    VARCHAR(20)  NOT NULL,
  `url`          VARCHAR(300) NOT NULL,
  `originalName` VARCHAR(200) NOT NULL,
  `uploadedById` VARCHAR(191) NOT NULL,
  `createdAt`    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    DATETIME(3)  NOT NULL,

  -- 같은 건에 같은 종류를 두 장 두지 않는다 — 어느 것이 진짜인지 모르게 된다
  UNIQUE INDEX `InspectionDocument_bookingId_kind_key`(`bookingId`, `kind`),
  INDEX `InspectionDocument_carNumber_idx`(`carNumber`),
  INDEX `InspectionDocument_uploadedById_idx`(`uploadedById`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `InspectionDocument`
  ADD CONSTRAINT `InspectionDocument_uploadedById_fkey`
  FOREIGN KEY (`uploadedById`) REFERENCES `Employee`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
