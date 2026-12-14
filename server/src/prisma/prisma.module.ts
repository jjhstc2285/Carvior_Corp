import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ControlPrismaService } from './control-prisma.service';
import { PrismaService } from './prisma.service';

/**
 * DB 연결 두 가지를 함께 내준다.
 *
 *  · PrismaService        — 그 요청의 **상사 자료**. (상사별 DB 분리가 끝나면 요청마다 갈린다)
 *  · ControlPrismaService — 상사와 무관하게 늘 같은 곳. 상사 명단·개설 신청·로그인 색인.
 *
 * 전역으로 둔다 — 37개 파일이 쓰는데 모듈마다 imports 에 끼워 넣으면 한 군데는 꼭 빠뜨린다.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [PrismaService, ControlPrismaService],
  exports: [PrismaService, ControlPrismaService],
})
export class PrismaModule {}
