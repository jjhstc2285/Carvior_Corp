import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TenantClientRegistry } from '../tenants/tenant-client.registry';
import { ControlPrismaService } from './control-prisma.service';
import { PrismaService, createRoutingPrisma, logRoutingReady } from './prisma.service';

/**
 * DB 연결 두 가지를 함께 내준다.
 *
 *  · PrismaService        — 그 요청의 **상사 자료**. 요청마다 상사 DB 로 갈린다.
 *  · ControlPrismaService — 상사와 무관하게 늘 같은 곳. 상사 명단·개설 신청·로그인 색인.
 *
 * 전역으로 둔다 — 37개 파일이 쓰는데 모듈마다 imports 에 끼워 넣으면 한 군데는 꼭 빠뜨린다.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    ControlPrismaService,
    TenantClientRegistry,
    {
      // 클래스를 그대로 쓰지 않고 공장을 둔다 — 실체는 상사를 가려 주는 대리자다.
      // 37개 파일은 전과 똑같이 PrismaService 를 주입받고, 바뀐 걸 모른다.
      provide: PrismaService,
      useFactory: (registry: TenantClientRegistry) => {
        logRoutingReady();
        return createRoutingPrisma(registry);
      },
      inject: [TenantClientRegistry],
    },
  ],
  exports: [PrismaService, ControlPrismaService, TenantClientRegistry],
})
export class PrismaModule {}
