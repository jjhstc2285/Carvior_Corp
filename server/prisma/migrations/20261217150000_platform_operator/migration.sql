-- 카비어 운영자 표시.
--
-- 전에는 "1번 상사의 관리자"가 곧 카비어 운영자였는데, 1번은 애니원모터스다.
-- 둘이 같은 줄이라 카비어에 전체보기를 주면 애니원이 남의 상사 자료를 같이 본다.
ALTER TABLE `Employee` ADD COLUMN `platformOperator` BOOLEAN NOT NULL DEFAULT false;

-- 지금 되는 일을 그대로 되게 둔다.
--
-- 켜진 사람이 아무도 없는 채로 올리면 상사 개설 승인·사업자등록증 열람이 통째로
-- 잠겨서, 열쇠를 가진 사람이 아무도 없게 된다. 지금 그 일을 하고 있는 사람들에게
-- 그대로 준 다음, 화면에서 하나씩 내리는 순서로 간다.
--
-- 1번 상사 DB 에서만 걸린다. 다른 상사 DB 의 직원은 tenantId 가 자기 번호라 안 걸린다.
UPDATE `Employee` SET `platformOperator` = true WHERE `role` = 'ADMIN' AND `tenantId` = 1;
