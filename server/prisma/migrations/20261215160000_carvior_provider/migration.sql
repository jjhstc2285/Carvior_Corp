-- carvior.store 계정으로 넘어오시는 길을 추가한다.
--
-- 저쪽에 카카오로 들어가셨든 이메일로 들어가셨든, 여기서는 carvior 회원번호 하나로
-- 가린다(authKey = `CARVIOR:<회원번호>`). 저쪽 로그인 수단을 그대로 따라가면
-- 이메일로 가입하신 분은 여기 붙일 열쇠가 없어서 받아 드릴 수가 없다.
ALTER TABLE `Employee` MODIFY `provider` ENUM('KAKAO', 'NAVER', 'LOCAL', 'CARVIOR') NULL;
ALTER TABLE `SignupRequest` MODIFY `provider` ENUM('KAKAO', 'NAVER', 'LOCAL', 'CARVIOR') NULL;
