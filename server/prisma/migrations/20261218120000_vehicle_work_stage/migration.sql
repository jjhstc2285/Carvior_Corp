-- 차가 지금 어디 가 있나.
--
-- 상품화 일정(PrepSchedule)은 "언제 무엇을 했나"를 적고, 매입 정산의 상품화 비용 명세는
-- "얼마가 나갔나"를 적는다. 둘 다 일이 끝나고 나서 적는 값이라, "오늘 이 차가 판금집에
-- 가 있는지" 는 어느 표에도 없었다 — 전화해서 물어보는 수밖에 없었다.
--
-- 그래서 지금 자리만 한 줄로 적는다. 차 한 대에 한 줄(vehicleNumber UNIQUE)이고,
-- 보낼 때 고치고 돌아오면 다시 고친다. 몇 번 갔다 왔는지는 세지 않는다 —
-- 그건 비용 명세가 이미 세고 있어서, 여기서 또 세면 두 숫자가 어긋난다.
--
-- ⚠ PrepSchedule.outsourcedOn 을 돌려쓰지 않았다. 그 칸은 "외주 일정을 잡은 날"이고
--   여기는 "차가 나가 있는 날"이라, 한 칸에 담으면 나흘 목표 집계가 틀어진다.
CREATE TABLE `VehicleWorkStage` (
    `id` VARCHAR(191) NOT NULL,
    `vehicleNumber` VARCHAR(30) NOT NULL,
    `place` ENUM('SHOP', 'DENT', 'GARAGE', 'POLISH', 'PERFORMANCE', 'OTHER') NOT NULL DEFAULT 'SHOP',
    `vendorName` VARCHAR(60) NOT NULL DEFAULT '',
    `sentOn` DATE NULL,
    `backOn` DATE NULL,
    `memo` VARCHAR(191) NOT NULL DEFAULT '',
    `updatedById` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `VehicleWorkStage_vehicleNumber_key`(`vehicleNumber`),
    INDEX `VehicleWorkStage_place_idx`(`place`),
    INDEX `VehicleWorkStage_updatedById_idx`(`updatedById`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 찍은 사람이 그만둬 직원 줄이 지워져도 기록은 남아야 한다 — 이름만 비운다.
ALTER TABLE `VehicleWorkStage` ADD CONSTRAINT `VehicleWorkStage_updatedById_fkey`
    FOREIGN KEY (`updatedById`) REFERENCES `Employee`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
