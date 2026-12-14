import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

/**
 * 상사와 무관하게 **항상 같은 DB**를 보는 연결.
 *
 * 상사별로 DB를 가르고 나면, 로그인은 난처해진다 — 아이디만 받아서는 어느 상사 DB를
 * 뒤져야 하는지 모르는데, 그걸 알려면 어딘가 한 곳은 상사와 무관하게 읽을 수 있어야 한다.
 * 여기가 그 한 곳이다. 상사 명단(Tenant), 상사 개설 신청, 로그인 색인이 여기 산다.
 *
 * 기본값은 DATABASE_URL 그대로다 — 즉 **지금은 애니원 DB가 곧 명단 DB**다. 그래서 이
 * 파일이 들어와도 동작이 하나도 안 바뀐다. 나중에 명단만 따로 떼고 싶어지면
 * CONTROL_DATABASE_URL 을 주고 데이터를 옮기면 되고, 코드는 안 고쳐도 된다.
 *
 * ⚠ 이 연결로 출퇴근·상담 같은 상사 자료를 읽지 말 것. 그건 상사마다 다른 DB에 있다.
 *   여기서 읽으면 늘 1번 상사 것만 나온다.
 */
@Injectable()
export class ControlPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ControlPrismaService.name);
  private readonly separate: boolean;

  constructor(config: ConfigService) {
    const control = config.get<string>('CONTROL_DATABASE_URL', '');
    const main = config.getOrThrow<string>('DATABASE_URL');
    const url = control || main;
    super({ datasources: { db: { url } } });
    this.separate = Boolean(control) && control !== main;
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log(
      this.separate
        ? '상사 명단 → CONTROL_DATABASE_URL (본 DB와 분리됨)'
        : '상사 명단 → DATABASE_URL (1번 상사 DB와 같은 곳)',
    );
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
