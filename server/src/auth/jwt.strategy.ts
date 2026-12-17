import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from './current-user.decorator';
import { markPlatformOperator } from '../tenants/tenant-context';

interface JwtPayload {
  sub: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  // 토큰에 담긴 role을 그대로 믿지 않고 매 요청마다 DB에서 다시 읽는다.
  // 퇴사 처리하거나 권한을 내렸을 때 기존 토큰이 계속 통하는 걸 막기 위함.
  async validate(payload: JwtPayload): Promise<AuthUser> {
    const employee = await this.prisma.employee.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        name: true,
        position: true,
        department: true,
        role: true,
        active: true,
        tenantId: true,
        platformOperator: true,
        vehicleEditor: true,
      },
    });

    if (!employee || !employee.active) {
      throw new UnauthorizedException('사용할 수 없는 계정입니다.');
    }

    /*
      문맥에도 같이 채운다.

      서비스 쪽 guardPlatformAdmin() 이 이 값을 본다. AuthUser 로만 넘기면 서비스
      37개 중 어딘가는 인자를 안 받고 있어서, 새 길이 생길 때마다 넘기는 걸 잊는다.
    */
    if (employee.platformOperator) markPlatformOperator();

    return {
      id: employee.id,
      name: employee.name,
      position: employee.position,
      department: employee.department,
      role: employee.role,
      // 토큰이 아니라 DB에서 읽는다 — role과 같은 이유다. 상사를 옮겼는데 기존 토큰이
      // 옛 상사 자료를 계속 보는 일이 없어야 한다.
      tenantId: employee.tenantId,
      // 운영자 표시를 내린 사람이 들고 있던 토큰으로 계속 남의 상사를 보면 안 된다
      platformOperator: employee.platformOperator,
      // 권한을 거둬들인 사람이 들고 있던 토큰으로 계속 고치면 안 된다 — DB 에서 읽는다
      vehicleEditor: employee.vehicleEditor,
    };
  }
}
