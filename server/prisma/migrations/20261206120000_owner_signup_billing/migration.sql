-- 상사 개설 신청에 세금계산서용 정보를 받는다.
--
-- 프로그램 자체는 무료로 주지만 검차는 돈을 받는다. 그 청구서를 보낼 곳을
-- 개설 신청 때 같이 받아 두지 않으면, 첫 검차가 끝난 뒤에 다시 전화해서
-- 사업자등록증과 이메일을 물어야 한다.
--
-- `email` 을 `taxEmail` 로 이름만 바꾼다(값은 그대로 따라온다).
-- 쓰임을 "연락용 이메일"에서 "세금계산서 받을 곳"으로 좁히는 것이라,
-- 칸을 하나 더 만들어 대표님께 이메일을 두 번 묻지 않는다.
ALTER TABLE `OwnerSignupRequest`
  CHANGE COLUMN `email` `taxEmail` VARCHAR(120) NOT NULL DEFAULT '';

-- 사업자등록증 파일이 있는 자리.
--
-- ⚠ 주소(URL)가 아니라 **키**를 담는다. 사업자등록증에는 대표자 성명·주소·등록번호가
--   같이 찍혀 있어서, 차량 사진처럼 공개 주소로 두면 주소를 아는 누구나 열 수 있다.
--   관리자 화면이 로그인된 상태로 서버에 물어볼 때만 서버가 내용을 내준다.
ALTER TABLE `OwnerSignupRequest`
  ADD COLUMN `bizLicenseKey` VARCHAR(300) NOT NULL DEFAULT '';
