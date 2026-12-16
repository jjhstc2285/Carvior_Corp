import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, OnGatewayDisconnect, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Role } from '@prisma/client';
import type { Server, Socket } from 'socket.io';
import { PrismaService } from '../prisma/prisma.service';
import { ANYONE_TENANT_ID, currentTenantId, runForTenant } from '../tenants/tenant-context';
import { TenantClientRegistry } from '../tenants/tenant-client.registry';

/** 브라우저가 듣는 이벤트 이름 — 프론트 src/lib/socket.ts 와 맞춰야 한다. */
export const REALTIME_EVENT = {
  /** 알림이 하나 생겼다(승인/반려·출퇴근 누락 등) */
  notification: 'notification',
  /**
   * 근태 승인함이 바뀌었다(신청이 들어오거나 처리됐다).
   *
   * 알림(notification)과 따로 두는 이유: 알림은 '읽을 거리'라 목록만 갱신하면 되지만,
   * 이건 화면의 승인 대기 목록을 다시 받아야 한다. 한 이벤트로 뭉치면 알림이 올 때마다
   * 관계없는 목록까지 다시 받게 된다.
   */
  attendanceInbox: 'attendance:inbox',
  /** 새 메시지가 도착했다 */
  chatMessage: 'chat:message',
  /** 내가 보낸 메시지를 상대가 읽었다 */
  chatRead: 'chat:read',
  /**
   * 매입 내역이 바뀌었다 — 카비어에서 자동으로 들어온 계약이 있다.
   *
   * 알림(notification)과 따로 두는 이유는 근태 승인함과 같다. 이건 읽을 거리가 아니라
   * 열려 있는 매입 관리 목록을 다시 받아야 한다는 신호다.
   */
  purchaseIntake: 'purchase:intake',
  /**
   * 카비어에 **우리 상사 앞으로** 새 검차가 접수됐다.
   *
   * 매입(purchase:intake)과 따로 두는 이유는 같다 — 읽을 거리가 아니라 열려 있는
   * 검차 목록을 다시 받아야 한다는 신호다. 한 이름으로 묶으면 매입이 바뀔 때마다
   * 검차 목록까지 다시 받는다.
   */
  inspectionNew: 'inspection:new',
  /**
   * 이미 접수된 우리 상사 건이 바뀌었다 — 평가사가 시간을 조율했거나, 담당이
   * 붙었거나, 취소됐다.
   *
   * 접수(inspection:new)와 따로 두는 이유: 화면에 띄우는 글이 다르다. 새 건은
   * "들어왔다"면 되지만 변경은 "무엇이 바뀌었는지"를 적어야 쓸모가 있다.
   */
  inspectionChanged: 'inspection:changed',
} as const;

export type RealtimeEvent = (typeof REALTIME_EVENT)[keyof typeof REALTIME_EVENT];

function employeeRoom(employeeId: string): string {
  return `employee:${employeeId}`;
}

/**
 * 관리자방·전체방은 **상사마다 따로**다.
 *
 * 하나로 두면 2번 상사 관리자가 애니원 관리자와 같은 방에 들어가서, 애니원의 근태 승인
 * 알림을 그대로 받는다. 웹소켓은 요청이 아니라서 미들웨어도 가드도 안 타고, 그래서
 * 이 구멍은 화면 어디에도 안 드러난다 — 방 이름으로 갈라 두는 게 유일한 방어다.
 *
 * 개인방(employeeRoom)은 가르지 않아도 된다 — 직원 id 가 cuid 라 상사끼리 겹치지 않는다.
 */
function adminRoom(tenantId: number): string {
  return `t${tenantId}:role:admin`;
}

function tenantRoom(tenantId: number): string {
  return `t${tenantId}:all`;
}

/**
 * 실시간 알림 게이트웨이.
 *
 * 지금까지 알림은 DB에만 쌓여서 새로고침해야 보였다. 브라우저를 열어둔 사람에게 바로
 * 띄우기 위해 socket.io를 붙인다.
 *
 * 인증은 HTTP와 같은 JWT를 쓴다 — 접속할 때 handshake.auth.token 으로 받아서 검증하고,
 * 통과한 소켓만 자기 방(employee:<id>)에 넣는다. 검증 못 하면 바로 끊는다.
 * 방에 넣는 이유: 알림을 보낼 때 "누구에게"를 소켓 목록을 뒤지지 않고 room 하나로 지정할 수 있다.
 */
@WebSocketGateway({
  path: '/socket.io',
  cors: { origin: true, credentials: true },
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  private server!: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    /** 옛 토큰을 1번으로 쳐 줘도 되는지(= 아직 상사가 하나뿐인지) 묻는 데만 쓴다. */
    private readonly registry: TenantClientRegistry,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const token = this.tokenOf(client);
    if (!token) {
      client.disconnect(true);
      return;
    }

    let employeeId: string;
    let tenantId: number;
    try {
      const payload = this.jwt.verify<{ sub: string; pending?: boolean; tid?: number }>(token);
      // 소셜 연결 대기용 단기 토큰으로는 실시간 채널을 못 쓰게 막는다.
      if (payload.pending || !payload.sub) throw new Error('invalid token');
      employeeId = payload.sub;
      /*
        웹소켓은 express 미들웨어를 안 탄다 — 상사를 여기서 직접 꺼내야 한다.

        tid 없는 옛 토큰은 1번(애니원)으로 쳐 주되, **상사가 하나뿐일 때만** 그렇게 한다.
        둘 이상인데 1번으로 쳐 주면 2번 상사 사람이 애니원 알림방에 들어앉는다.
        둘째 상사가 열리는 순간 이 되돌이는 스스로 닫히고, 그 사람은 다시 로그인하면 된다.
      */
      if (typeof payload.tid === 'number') tenantId = payload.tid;
      else if (this.registry.singleTenant()) tenantId = ANYONE_TENANT_ID;
      else throw new Error('tenant unknown');
    } catch {
      client.disconnect(true);
      return;
    }

    // 토큰이 살아 있어도 퇴사 처리된 계정이면 붙이지 않는다.
    const employee = await runForTenant(tenantId, () =>
      this.prisma.employee.findUnique({
        where: { id: employeeId },
        select: { id: true, role: true, active: true },
      }),
    );
    if (!employee?.active) {
      client.disconnect(true);
      return;
    }

    client.data.employeeId = employee.id;
    client.data.tenantId = tenantId;
    await client.join(employeeRoom(employee.id));
    await client.join(tenantRoom(tenantId));
    if (employee.role === Role.ADMIN) await client.join(adminRoom(tenantId));

    this.logger.log(`연결: ${employee.id} (${tenantId}번 상사)${employee.role === Role.ADMIN ? ' 관리자' : ''}`);
  }

  handleDisconnect(client: Socket): void {
    const employeeId = client.data?.employeeId as string | undefined;
    if (employeeId) this.logger.log(`해제: ${employeeId}`);
  }

  /**
   * 특정 직원의 열려 있는 모든 탭으로 보낸다.
   * 아무 탭도 안 열려 있으면 그냥 사라진다 — 내용은 DB에 남아 있으니 다음 접속에 목록으로 본다.
   */
  toEmployee(employeeId: string, event: RealtimeEvent, payload: unknown): void {
    this.server?.to(employeeRoom(employeeId)).emit(event, payload);
  }

  /** 여러 명에게 한 번에 — 승인 대기 알림처럼 관리자 여러 명이 대상일 때 */
  toEmployees(employeeIds: string[], event: RealtimeEvent, payload: unknown): void {
    if (employeeIds.length === 0) return;
    this.server?.to(employeeIds.map(employeeRoom)).emit(event, payload);
  }

  /** 그 상사의 관리자 전원 — 누가 관리자인지 조회하지 않아도 되게 접속 때 방에 넣어둔다. */
  toAdmins(event: RealtimeEvent, payload: unknown): void {
    const tenantId = this.senderTenant('toAdmins');
    if (tenantId == null) return;
    this.server?.to(adminRoom(tenantId)).emit(event, payload);
  }

  /**
   * 보내는 쪽의 상사.
   *
   * 못 알아내면 **보내지 않는다.** 알림은 원래 못 받으면 사라지는 것이라(탭이 닫혀 있으면
   * 그냥 사라진다) 안 보내도 자료는 DB 에 남는다. 반대로 상사를 모르는 채로 보내면 남의
   * 상사 화면에 뜬다 — 그쪽이 훨씬 나쁘다.
   */
  private senderTenant(where: string): number | null {
    const tenantId = currentTenantId();
    if (tenantId == null) {
      this.logger.warn(`상사를 몰라 실시간 알림을 보내지 않았습니다 (${where}).`);
    }
    return tenantId;
  }

  /**
   * 접속한 사람 전원. 누구의 것도 아닌 공용 목록이 바뀌었을 때 쓴다(매입 내역 등).
   * 개인 알림에는 쓰지 않는다 — 남의 알림까지 가면 안 된다.
   */
  toAll(event: RealtimeEvent, payload: unknown): void {
    // "접속한 사람 전원"은 이제 **그 상사의** 전원이다. 전체로 쏘면 남의 상사 화면이 같이 바뀐다.
    const tenantId = this.senderTenant('toAll');
    if (tenantId == null) return;
    this.server?.to(tenantRoom(tenantId)).emit(event, payload);
  }

  /** 토큰은 handshake.auth 로 받는 게 기본이고, 쿼리스트링도 허용한다(디버깅 편의). */
  private tokenOf(client: Socket): string | null {
    const fromAuth = (client.handshake.auth as { token?: unknown } | undefined)?.token;
    if (typeof fromAuth === 'string' && fromAuth) return fromAuth;

    const fromQuery = client.handshake.query?.token;
    if (typeof fromQuery === 'string' && fromQuery) return fromQuery;

    return null;
  }
}
