-- 과진단·오진단 같은 문제 제기와, 우리 건에서 빼 둔 평가사.
--
-- 전에는 이런 말이 전화와 단톡방에만 남았다. 같은 평가사에게 같은 문제가 반복돼도
-- 숫자로 꺼낼 수 없어서 "저 사람 좀 그런 것 같다" 는 느낌 말고는 근거가 없었다.
--
-- 우리 DB 에 둔다 — 상사가 상사 입장에서 적는 말이다. 카비어에 바로 올리면 그건
-- 공식 이의제기가 되고, 적는 사람이 조심하게 되어 솔직한 기록이 안 남는다.
CREATE TABLE `InspectionClaim` (
  `id`          VARCHAR(191) NOT NULL,
  `bookingId`   INTEGER      NOT NULL,
  `carNumber`   VARCHAR(20)  NOT NULL,
  `driverId`    VARCHAR(40)  NULL,
  `driverName`  VARCHAR(40)  NULL,
  `kind`        VARCHAR(20)  NOT NULL,
  `note`        TEXT         NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`   DATETIME(3)  NOT NULL,

  UNIQUE INDEX `InspectionClaim_bookingId_key`(`bookingId`),
  INDEX `InspectionClaim_driverId_idx`(`driverId`),
  INDEX `InspectionClaim_createdById_idx`(`createdById`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `InspectionClaim`
  ADD CONSTRAINT `InspectionClaim_createdById_fkey`
  FOREIGN KEY (`createdById`) REFERENCES `Employee`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- 평가사를 자르는 게 아니라 우리 화면에서 고를 수 없게 하는 것이다.
CREATE TABLE `ExcludedDriver` (
  `id`          VARCHAR(191) NOT NULL,
  `driverId`    VARCHAR(40)  NOT NULL,
  `driverName`  VARCHAR(40)  NOT NULL,
  `reason`      TEXT         NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `createdAt`   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX `ExcludedDriver_driverId_key`(`driverId`),
  INDEX `ExcludedDriver_createdById_idx`(`createdById`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `ExcludedDriver`
  ADD CONSTRAINT `ExcludedDriver_createdById_fkey`
  FOREIGN KEY (`createdById`) REFERENCES `Employee`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
