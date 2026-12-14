import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';

/** 열쇠가 이보다 짧으면 받지 않는다 — 짧은 열쇠는 없느니만 못하다. */
const MIN_KEY_LENGTH = 24;

/**
 * 사람이 아니라 **서버**가 부르는 자리를 지키는 가드.
 *
 * 카비어 어드민(대시보드)에서 상사 개설 신청을 보고 승인하려면, 대시보드 쪽 서버가
 * 여기를 불러야 한다. 그런데 그쪽에는 biz 직원 계정이 없다 — 카비어 운영자는 biz 에
 * 가입한 사람이 아니다. 그래서 사람 토큰 대신 서버끼리 아는 열쇠로 연다.
 *
 * ⚠ 이 열쇠로 열리는 것은 **상사를 여는 권한**이다. 사업자등록증을 보고, 새 DB 를 만들고,
 *   대표님 계정을 찍어내는 자리다. 그래서 두 가지를 지킨다.
 *
 *   1) 열쇠가 없거나 짧으면 **전부 막는다.** 흔한 실수가 "env 를 안 넣었더니 가드가
 *      통과시키더라"인데, 그러면 배포하는 순간 상사 개설이 아무에게나 열린다.
 *      카비어 어드민이 안 되는 건 전화 한 통으로 알지만, 열린 건 아무도 모른다.
 *
 *   2) 브라우저에는 이 열쇠를 절대 내보내지 않는다. 대시보드가 쓰는
 *      NEXT_PUBLIC_STORE_ITEMS_INTERNAL_KEY 는 번들에 글자로 박혀 누구나 읽을 수 있다 —
 *      그 방식을 여기에 쓰면 안 된다. 반드시 서버(carvior-back)에서만 부른다.
 */
@Injectable()
export class InternalKeyGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger('internal-key');

  constructor(private readonly config: ConfigService) {}

  private get key(): string {
    return (this.config.get<string>('BIZ_INTERNAL_KEY') ?? '').trim();
  }

  /**
   * 뜰 때 한 줄 남긴다.
   *
   * 열쇠가 비어 있으면 막혀 있다는 뜻인데, 그걸 모르면 "카비어 어드민에서 신청이
   * 안 보인다"를 배포 문제로 착각해서 며칠을 헤맨다. 열쇠 자체는 적지 않는다 —
   * 로그는 여럿이 본다.
   */
  onModuleInit(): void {
    const key = this.key;
    if (!key) {
      this.logger.warn(
        '내부 열쇠가 없습니다(.env BIZ_INTERNAL_KEY). 카비어 어드민에서 상사 개설 신청을 볼 수 없습니다 — 모두 막습니다.',
      );
    } else if (key.length < MIN_KEY_LENGTH) {
      this.logger.warn(
        `내부 열쇠가 너무 짧습니다(${key.length}자, ${MIN_KEY_LENGTH}자 이상이어야 합니다). 모두 막습니다.`,
      );
    } else {
      this.logger.log('내부 열쇠 확인됨 — 카비어 어드민에서 상사 개설 신청을 처리할 수 있습니다.');
    }
  }

  canActivate(ctx: ExecutionContext): boolean {
    const expected = this.key;

    // 열쇠가 없으면 통과가 아니라 차단이다. 위 주석 1) 참고.
    if (!expected || expected.length < MIN_KEY_LENGTH) {
      throw new ForbiddenException('내부 호출이 설정되지 않았습니다.');
    }

    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
    const raw = req.headers['x-internal-key'];
    const given = typeof raw === 'string' ? raw.trim() : '';
    if (!given || !same(given, expected)) {
      // 어떤 열쇠가 왔는지는 남기지 않는다 — 오타 한 글자라도 로그에 남으면 샌다.
      throw new ForbiddenException('내부 호출 권한이 없습니다.');
    }
    return true;
  }
}

/**
 * 글자 수까지 가려서 비교한다.
 *
 * `a === b` 는 틀린 글자가 나오는 즉시 끝나서, 걸린 시간으로 "앞 몇 글자가 맞았는지"를
 * 알아낼 수 있다. 느린 길이지만 어차피 상사 여는 자리라 하루에 몇 번 안 온다.
 * 길이가 다르면 timingSafeEqual 이 던지므로 먼저 거른다(길이는 어차피 숨겨지지 않는다).
 */
function same(given: string, expected: string): boolean {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
