import { IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { DEPARTMENTS } from '../../employees/departments';

/**
 * 회원가입 신청.
 *
 * 아이디는 로그인에 쓰는 값이라 형식을 좁게 잡는다 — 공백이나 한글이 섞이면
 * 나중에 본인도 못 치는 아이디가 된다.
 */
export class SignupDto {
  @IsString()
  @Matches(/^[a-z0-9._-]{4,20}$/, {
    message: '아이디는 영문 소문자·숫자·(._-) 조합 4~20자여야 합니다.',
  })
  loginId!: string;

  @IsString()
  @MinLength(8, { message: '비밀번호는 8자 이상으로 정해주세요.' })
  @MaxLength(72) // bcrypt가 72바이트까지만 본다 — 더 길게 받으면 뒤가 조용히 잘린다
  password!: string;

  @IsString() @IsNotEmpty({ message: '이름을 입력해 주세요.' }) @MaxLength(30) name!: string;
  @IsOptional() @IsString() @MaxLength(30) position?: string;
  /** 소속 팀 — 작업일지를 팀끼리 나눠 보는 기준이다 */
  @IsOptional() @IsIn(DEPARTMENTS as unknown as string[]) department?: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;

  /**
   * 어느 상사로 들어가는가 — 상사 코드.
   *
   * 상사가 하나뿐이던 동안에는 물을 필요가 없었고, 그래서 지금도 **선택**이다.
   * 비어 있으면 서버가 "상사가 하나뿐일 때만" 그것으로 친다. 둘 이상이면 골라야 한다.
   */
  @IsOptional() @IsString() @MaxLength(40) shopCode?: string;
}

/**
 * 상사 개설 승인 — 여기서 상사가 실제로 열린다.
 *
 * 신청서에 있는 값(상호·대표자)은 다시 받지 않는다. 관리자가 정해야 하는 것만 받는다:
 * 코드와 대표님 아이디다. 둘 다 **한 번 정하면 바꾸기 번거로운** 값이라 사람이 정한다 —
 * 코드는 carvior 의 발주사 코드와 같아야 하고, 아이디는 전 상사를 통틀어 유일해야 한다.
 */
export class ApproveOwnerSignupDto {
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,39}$/, {
    message: '상사 코드는 영문 소문자·숫자·- 조합 2~40자여야 합니다.',
  })
  code!: string;

  @IsString()
  @Matches(/^[a-z0-9._-]{4,20}$/, {
    message: '대표님 아이디는 영문 소문자·숫자·(._-) 조합 4~20자여야 합니다.',
  })
  ownerLoginId!: string;

  /** 사이드바·서류에 찍히는 상호. 비우면 신청서의 상사 이름을 그대로 쓴다. */
  @IsOptional() @IsString() @MaxLength(80) name?: string;

  /**
   * carvior.store 에서 이 상사를 가리키는 상호.
   *
   * 이 값이 저쪽 회원의 companyName 과 같으면 같은 상사 사람으로 보고, 카카오로
   * 들어오실 때 승인 없이 넣어 드리거나(딜러 승인된 분) 신청서를 채워 올린다.
   * 비워 두면 연동이 안 될 뿐 상사는 정상으로 열린다 — 나중에 채워도 된다.
   */
  @IsOptional() @IsString() @MaxLength(80) carviorCompany?: string;
}

export class RejectOwnerSignupDto {
  @IsOptional() @IsString() @MaxLength(191) note?: string;
}

export class ReviewSignupDto {
  @IsIn(['approve', 'reject']) action!: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(191) note?: string;

}

/**
 * 상사 개설 신청.
 *
 * 직원 가입과 달리 아이디·비밀번호를 받지 않는다. 여기서 계정이 생기지 않기 때문이다 —
 * 사람이 확인하고 상사를 연 다음에야 대표님 계정이 만들어진다.
 *
 * ⚠ 이 폼은 multipart 로 온다(사업자등록증 파일이 같이 붙는다). 그래서 모든 값이
 *   문자열이다 — 숫자를 기대하는 검증을 붙이면 전부 떨어진다.
 */
/*
  상사 개설 신청서.

  검사 메시지를 하나도 빠짐없이 한국어로 적어 둔다. 비워 두면 class-validator 가
  "shopName must be shorter than or equal to 80 characters" 를 그대로 내보내는데,
  브라우저 번역기가 그걸 "shopName은 80자 이하여야 합니다" 로 바꿔 놓는다 — 세 글자를
  넣은 대표님이 그 글을 보게 된다(2026-12-15 실제로 그랬다). 여기는 로그인 전,
  카비어를 처음 보는 사람이 만나는 화면이라 더 그렇다.
*/
export class OwnerSignupDto {
  @IsString({ message: '상사 이름을 입력해 주세요.' })
  @IsNotEmpty({ message: '상사 이름을 입력해 주세요.' })
  @MaxLength(80, { message: '상사 이름은 80자까지 입력하실 수 있습니다.' })
  shopName!: string;
  @IsString({ message: '대표자 성함을 입력해 주세요.' })
  @IsNotEmpty({ message: '대표자 성함을 입력해 주세요.' })
  @MaxLength(30, { message: '대표자 성함은 30자까지 입력하실 수 있습니다.' })
  ownerName!: string;

  @IsString({ message: '연락처를 입력해 주세요.' })
  @Matches(/^[0-9-]{9,20}$/, { message: '연락처는 숫자와 - 로만 입력해 주세요.' })
  phone!: string;

  /**
   * 사업자등록번호 — 필수다.
   *
   * 프로그램은 무료지만 검차는 돈을 받는다. 세금계산서를 끊으려면 등록번호가 있어야 하고,
   * 개설 때 안 받으면 첫 검차가 끝난 뒤에 다시 전화해서 물어야 한다.
   */
  @IsString({ message: '사업자등록번호를 입력해 주세요.' })
  @Matches(/^[0-9]{3}-?[0-9]{2}-?[0-9]{5}$/, {
    message: '사업자등록번호를 000-00-00000 형식으로 입력해 주세요.',
  })
  bizNumber!: string;

  /** 세금계산서 받을 이메일 — 필수다. 여기로 검차 청구서가 간다. */
  @IsEmail({}, { message: '세금계산서 받을 이메일을 정확히 입력해 주세요.' })
  @MaxLength(120, { message: '이메일 주소가 너무 깁니다.' })
  taxEmail!: string;
  @IsOptional() @IsString() @MaxLength(40, { message: '지역은 40자까지 입력하실 수 있습니다.' }) region?: string;
  @IsOptional() @IsString() @MaxLength(20, { message: '인원은 20자까지 입력하실 수 있습니다.' }) headcount?: string;
  @IsOptional() @IsString() @MaxLength(500, { message: '남기실 말씀은 500자까지 입력하실 수 있습니다.' }) memo?: string;
}

/**
 * 내 신청이 어떻게 됐는지 — 로그인 전에 물어보는 자리.
 *
 * 왜 연락처만으로 안 받나. 연락처 하나면 아무 번호나 넣어 보며 남의 상호·지역·진행
 * 상태를 긁을 수 있다. 사업자등록번호까지 같이 맞아야 내준다 — 둘 다 아는 사람은
 * 사실상 신청하신 본인뿐이다.
 */
export class OwnerSignupStatusDto {
  @IsString({ message: '연락처를 입력해 주세요.' })
  @Matches(/^[0-9-]{9,20}$/, { message: '연락처는 숫자와 - 로만 입력해 주세요.' })
  phone!: string;

  @IsString({ message: '사업자등록번호를 입력해 주세요.' })
  @Matches(/^[0-9]{3}-?[0-9]{2}-?[0-9]{5}$/, {
    message: '사업자등록번호를 000-00-00000 형식으로 입력해 주세요.',
  })
  bizNumber!: string;
}
