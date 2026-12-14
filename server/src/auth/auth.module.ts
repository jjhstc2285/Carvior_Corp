import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { SignOptions } from 'jsonwebtoken';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { InternalKeyGuard } from './internal-key.guard';
import { InternalOwnerSignupController } from './internal.controller';
import { JwtStrategy } from './jwt.strategy';
import { RedisModule } from '../redis/redis.module';
import { TelegramModule } from '../telegram/telegram.module';
import { CarviorModule } from '../carvior/carvior.module';
import { TenantProvisionerService } from '../tenants/tenant-provisioner.service';

@Module({
  imports: [
    PassportModule,
    RedisModule,
    // 상사 개설 신청이 들어오면 카비어 운영방에 알린다.
    TelegramModule,
    // 카카오로 들어온 분이 carvior.store 에 계신 분인지 물어본다.
    // (CarviorModule 은 AuthModule 을 모르므로 순환 참조가 생기지 않는다)
    CarviorModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        // env에서 오는 값이라 타입 단언이 필요하다("7d", "12h" 같은 형식 문자열).
        signOptions: { expiresIn: config.get<string>('JWT_EXPIRES_IN', '7d') as SignOptions['expiresIn'] },
      }),
    }),
  ],
  controllers: [AuthController, InternalOwnerSignupController],
  providers: [AuthService, JwtStrategy, TenantProvisionerService, InternalKeyGuard],
  // JwtModule 도 내보낸다 — 상사 미들웨어(TenantsModule)가 같은 비밀키로 토큰을 읽어야 한다.
  // 거기서 따로 설정하면 비밀키가 두 군데로 갈려서 한쪽만 바뀌는 날이 온다.
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
