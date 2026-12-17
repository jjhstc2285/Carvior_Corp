import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { makeTempPassword } from '../auth/temp-password';
import { assertVehicleEditorGranter } from '../auth/vehicle-editor';
import type { AuthUser } from '../auth/current-user.decorator';
import { ControlPrismaService } from '../prisma/control-prisma.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { isPlatformOperator, requireTenantId } from '../tenants/tenant-context';
import type { CreateEmployeeDto, UpdateEmployeeDto } from './dto/employee.dto';

/**
 * 직원 명단 캐시 열쇠 — **상사마다 다르다.**
 *
 * 전에는 `employees:list` 한 개였다. 상사마다 DB 를 갈라 놓고도 캐시는 레디스 한 곳에
 * 같이 쓰고 있어서, 2번 상사가 명단을 처음 열면 **애니원 직원 명단이 그대로 나왔다.**
 * DB 를 가른 뜻이 통째로 없어지는 자리다 — 캐시는 DB 바깥이라 Proxy 라우팅이 안 닿는다.
 *
 * 함수로 두는 이유: 상수로 두면 그 순간의 상사가 아니라 서버가 뜰 때의 값으로 굳는다.
 */
export function employeeListCacheKey(): string {
  return `employees:list:t${requireTenantId()}`;
}

const LIST_CACHE_TTL = 300; // 5분 — 명단은 거의 안 바뀌어서 캐시 효과가 크다

export interface EmployeeView {
  id: string;
  name: string;
  position: string;
  department: string | null;
  phones: string[];
  role: Role;
  active: boolean;
  /** 지금 상태 — 본인이 적는다. 안 적었으면 전부 null */
  statusEmoji: string | null;
  statusText: string | null;
  statusAt: string | null;
  /** 알선팀 타이틀 — LEADER / PRO / JUNIOR. 비어 있으면 알선팀이 아니다 */
  referralTitle: string;
  /**
   * 아이디·비밀번호로 들어오는 계정인가.
   *
   * 아이디 자체는 안 내려보낸다 — 이 목록은 전 직원이 볼 수 있어서, 남의 로그인 아이디까지
   * 뿌릴 이유가 없다. 화면은 "비밀번호 재발급 버튼을 보일지" 만 정하면 된다.
   * 카카오·네이버로만 들어오는 사람은 비밀번호가 아예 없어서 재발급할 것도 없다.
   */
  hasLoginId: boolean;
}

@Injectable()
export class EmployeesService {
  private readonly logger = new Logger(EmployeesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    /** 로그인 색인은 상사와 무관한 명단 DB 에 있다 — 직원을 지울 때 같이 지워야 한다. */
    private readonly control: ControlPrismaService,
  ) {}

  private readonly select = {
    id: true,
    name: true,
    position: true,
    department: true,
    role: true,
    active: true,
    // 알선팀 타이틀 — 이름 옆에 붙어 누가 팀장인지 한눈에 보이게 한다
    referralTitle: true,
    statusEmoji: true,
    statusText: true,
    statusAt: true,
    phones: { select: { number: true }, orderBy: { sortOrder: 'asc' as const } },
    // 화면에는 아이디를 안 주고 '있는가'만 준다(toView 에서 떨군다).
    loginId: true,
    // 카비어 운영자인가 — 누가 남의 상사를 볼 수 있는지는 상사 사람들도 봐야 한다
    platformOperator: true,
    // 차량 정보를 고칠 수 있는가 — 누구에게 물어보면 되는지 전 직원이 알아야 한다
    vehicleEditor: true,
  };

  private toView(row: {
    id: string;
    name: string;
    position: string;
    department: string | null;
    role: Role;
    active: boolean;
    statusEmoji: string | null;
    statusText: string | null;
    statusAt: Date | null;
    referralTitle: string;
    phones: { number: string }[];
    loginId: string | null;
    platformOperator: boolean;
    vehicleEditor: boolean;
  }): EmployeeView {
    const { loginId, ...rest } = row;
    return {
      ...rest,
      statusAt: row.statusAt?.toISOString() ?? null,
      phones: row.phones.map((p) => p.number),
      hasLoginId: Boolean(loginId),
    };
  }

  /**
   * 차량 수정 권한을 넘기거나 거둔다 — **대표·사무장만.**
   *
   * ⚠ Role.ADMIN 으로 열지 않는다. 관리자가 넷보다 많은 상사가 있어서, 역할로만 보면
   *   의도보다 넓다 — 권한을 넘기는 일 자체가 권한이라 직급으로 좁힌다.
   *
   * 대표·사무장은 이 표시가 없어도 할 수 있으므로(canEditVehicles 가 직급을 먼저
   * 본다) 그분들에게는 표시를 달 이유가 없다. 달아도 해롭지는 않아서 막지는 않는다 —
   * 막으면 "왜 안 켜지지" 를 물어보셔야 하고, 켜도 바뀌는 게 없다.
   */
  async setVehicleEditor(actor: AuthUser, id: string, on: boolean): Promise<EmployeeView> {
    assertVehicleEditorGranter(actor);
    await this.assertExists(id);

    const row = await this.prisma.employee.update({
      where: { id },
      data: { vehicleEditor: on },
      select: this.select,
    });
    await this.invalidate();
    this.logger.log(`${row.name} 님의 차량 수정 권한을 ${on ? '넘겼' : '거뒀'}습니다(${actor.name}).`);
    return this.toView(row);
  }

  /**
   * 카비어 운영자로 세우거나 내린다.
   *
   * ⚠ **Role.ADMIN 으로는 못 하는 일이다.** 상사마다 대표님이 ADMIN 이라, 역할로 열어
   *   두면 2번 상사 대표님이 스스로를 운영자로 세우고 남의 상사를 들여다본다.
   *   이미 운영자인 사람만 세울 수 있다 — 그래서 일반 직원 수정(update)과 길을 나눴다.
   *
   * 마지막 한 명은 못 내린다. 내리고 나면 상사를 열 수 있는 사람이 아무도 없고,
   * 되돌릴 화면도 같이 사라진다(그 화면을 운영자만 보기 때문이다).
   */
  async setPlatformOperator(id: string, on: boolean): Promise<EmployeeView> {
    if (!isPlatformOperator()) {
      throw new ForbiddenException('카비어 운영자만 쓸 수 있는 기능입니다.');
    }
    await this.assertExists(id);

    if (!on) {
      const left = await this.prisma.employee.count({
        where: { platformOperator: true, active: true, id: { not: id } },
      });
      if (left === 0) {
        throw new BadRequestException(
          '마지막 카비어 운영자입니다. 내리면 상사를 열 수 있는 사람이 아무도 없게 됩니다.',
        );
      }
    }

    const row = await this.prisma.employee.update({
      where: { id },
      data: { platformOperator: on },
      select: this.select,
    });
    await this.invalidate();
    return this.toView(row);
  }

  /**
   * 지금 상태를 적는다 — "🚗 외근 중" 처럼.
   *
   * 본인 것만 고친다. 남의 상태를 대신 적어주는 건 그 사람이 말한 게 아니게 된다.
   * 비우면 상태를 내린다. 목록 캐시를 지워야 다른 사람 화면에도 바로 보인다.
   */
  async setStatus(employeeId: string, dto: { emoji?: string | null; text?: string | null }) {
    const emoji = dto.emoji?.trim() || null;
    const text = dto.text?.trim() || null;
    const cleared = !emoji && !text;

    const row = await this.prisma.employee.update({
      where: { id: employeeId },
      data: {
        statusEmoji: emoji,
        statusText: text,
        statusAt: cleared ? null : new Date(),
      },
      select: this.select,
    });
    await this.redis.del(employeeListCacheKey());
    return this.toView(row);
  }

  async findAll(includeInactive = false): Promise<EmployeeView[]> {
    if (!includeInactive) {
      const cached = await this.redis.get<EmployeeView[]>(employeeListCacheKey());
      if (cached) return cached;
    }

    const rows = await this.prisma.employee.findMany({
      where: includeInactive ? {} : { active: true },
      select: this.select,
      orderBy: { createdAt: 'asc' },
    });
    const list = rows.map((r) => this.toView(r));

    if (!includeInactive) await this.redis.set(employeeListCacheKey(), list, LIST_CACHE_TTL);
    return list;
  }

  async findOne(id: string): Promise<EmployeeView> {
    const row = await this.prisma.employee.findUnique({ where: { id }, select: this.select });
    if (!row) throw new NotFoundException('해당 직원을 찾을 수 없습니다.');
    return this.toView(row);
  }

  async create(dto: CreateEmployeeDto): Promise<EmployeeView> {
    const row = await this.prisma.employee.create({
      data: {
        name: dto.name,
        position: dto.position,
        department: dto.department ?? null,
        role: dto.role ?? Role.EMPLOYEE,
        active: dto.active ?? true,
        /*
          상사를 박아 둔다.

          상사마다 DB 가 갈렸으니 없어도 될 것 같지만, 로그인 토큰의 tid 를 이 칸에서
          읽는다(auth.service 의 issue()). 기본값 1 로 두면 2번 상사 직원의 토큰에 1 이
          실려 나가서 애니원 자료를 보게 된다.
        */
        tenantId: requireTenantId(),
        phones: { create: (dto.phones ?? []).map((number, sortOrder) => ({ number, sortOrder })) },
      },
      select: this.select,
    });
    await this.invalidate();
    return this.toView(row);
  }

  async update(id: string, dto: UpdateEmployeeDto): Promise<EmployeeView> {
    await this.assertExists(id);

    // 관리자를 0명으로 만들어 아무도 못 들어가는 상황을 막는다.
    if (dto.role === Role.EMPLOYEE || dto.active === false) {
      await this.assertNotLastAdmin(id);
    }

    const row = await this.prisma.employee.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.position !== undefined ? { position: dto.position } : {}),
        ...(dto.department !== undefined ? { department: dto.department } : {}),
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        // 알선팀 타이틀 — 이 줄이 없으면 화면에서 골라도 아무 일도 안 일어난다
        ...(dto.referralTitle !== undefined ? { referralTitle: dto.referralTitle } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
        ...(dto.phones
          ? { phones: { deleteMany: {}, create: dto.phones.map((number, sortOrder) => ({ number, sortOrder })) } }
          : {}),
      },
      select: this.select,
    });
    await this.invalidate();
    return this.toView(row);
  }

  /**
   * 퇴사 처리는 삭제가 아니라 active=false 로 한다.
   * 출퇴근·정산 기록이 그 직원을 참조하고 있어서 실제로 지우면 이력이 통째로 날아간다.
   */
  async deactivate(id: string): Promise<void> {
    await this.assertExists(id);
    await this.assertNotLastAdmin(id);
    await this.prisma.employee.update({ where: { id }, data: { active: false } });
    await this.invalidate();
  }

  /**
   * 아주 지운다 — 남긴 기록은 '(퇴사자)' 앞으로 넘긴다.
   *
   * 퇴사 처리는 줄을 남겨 두지만, 잘못 만든 계정이나 하루 만에 그만둔 사람까지 목록에
   * 영영 남으면 정작 누가 다니는지 세기가 어려워진다.
   *
   * 그렇다고 기록을 같이 지울 수는 없다 — 그 사람이 올린 상담·정산·매입은 회사 기록이지
   * 그 사람 것이 아니다. 담당자 칸만 비우면 될 일인데, 담당자는 빈칸을 못 넣게 돼 있다
   * (모든 줄이 사람 하나를 가리켜야 한다). 그래서 '(퇴사자)'라는 빈 자리를 하나 두고
   * 거기로 몰아넣는다 — 화면에는 담당자가 '(퇴사자)'로 보이고, 사람 줄은 사라진다.
   *
   * 빈 자리는 하나만 쓴다. 지울 때마다 새로 만들면 '(퇴사자)'가 사람 수만큼 쌓인다.
   *
   * 본인 것만 있는 줄(전화번호·출퇴근·내 알림·정정 신청)은 같이 지운다. 남의 출퇴근을
   * 물려받을 수는 없다 — 이쪽은 DB가 알아서 따라 지운다.
   *
   * 식대와 딜러 인센티브도 지운다. 그 사람 몫으로 달마다 한 줄씩 적어 둔 값이라 넘길
   * 것이 아니고, 넘기면 받는 쪽의 그 달 줄과 부딪친다.
   */
  async hardRemove(id: string): Promise<{ moved: number }> {
    await this.assertExists(id);
    await this.assertNotLastAdmin(id);

    const held = await this.heldCounts(id);
    const total = held.reduce((sum, h) => sum + h.count, 0);
    const parkedId = total > 0 ? await this.parkedEmployeeId() : id;

    const move = { employeeId: parkedId };
    const where = { employeeId: id };

    await this.prisma.$transaction([
      // 업무 기록 — 담당자만 '(퇴사자)'로 바꾼다
      this.prisma.consultation.updateMany({ where, data: move }),
      this.prisma.purchaseIntake.updateMany({ where, data: move }),
      this.prisma.purchaseSettlement.updateMany({ where, data: move }),
      this.prisma.brokerageSettlement.updateMany({ where, data: move }),
      this.prisma.settlement.updateMany({ where, data: move }),
      this.prisma.parkingVehicle.updateMany({ where, data: move }),
      this.prisma.workLog.updateMany({ where, data: move }),
      this.prisma.cleaningLog.updateMany({ where, data: move }),
      this.prisma.vehicleExpenseLog.updateMany({ where, data: move }),
      this.prisma.approvalDocument.updateMany({ where, data: move }),
      // 그 사람 몫으로 적어 둔 값 — 넘기면 받는 쪽 줄과 부딪친다
      this.prisma.settlementMeal.deleteMany({ where }),
      this.prisma.dealerIncentive.deleteMany({ where }),
      // 방문 담당 딜러는 관계가 아니라 번호만 적어 둔 칸이다 — 비운다
      this.prisma.consultation.updateMany({ where: { visitDealerId: id }, data: { visitDealerId: null } }),
      this.prisma.employee.delete({ where: { id } }),
    ]);

    /*
      로그인 색인에서도 뺀다.

      안 빼면 그 아이디가 영영 묶인 채로 남는다 — 아이디는 전 상사를 통틀어 유일해야 해서,
      남아 있으면 같은 아이디를 다시 못 쓰고, 더 나쁘게는 없는 직원을 가리키는 줄이
      로그인 요청을 엉뚱한 상사 DB 로 보낸다.

      ⚠ 위 트랜잭션 밖이다. 색인은 다른 DB(명단 DB)라 같이 묶을 수 없다. 실패해도 삭제를
        되돌리지 않고 로그만 남긴다 — 직원은 이미 지워졌고, 남은 색인 줄은 사람이 치우면 된다.
    */
    try {
      await this.control.loginDirectory.deleteMany({ where: { employeeId: id } });
    } catch (e) {
      this.logger.warn(`로그인 색인을 지우지 못했습니다(직원 ${id}): ${(e as Error).message}`);
    }

    await this.invalidate();
    return { moved: total };
  }

  /**
   * 담당자를 비울 자리.
   *
   * 사람이 아니라 '빈칸' 노릇을 하는 줄이다. 퇴사로 두면 목록·담당자 고르기에서 안 보이고,
   * 기록에는 '(퇴사자)'로만 남는다.
   */
  private async parkedEmployeeId(): Promise<string> {
    const name = '(퇴사자)';
    const found = await this.prisma.employee.findFirst({ where: { name }, select: { id: true } });
    if (found) return found.id;

    const made = await this.prisma.employee.create({
      data: { name, position: '퇴사', active: false, role: Role.EMPLOYEE, tenantId: requireTenantId() },
      select: { id: true },
    });
    return made.id;
  }

  /** 그 사람 앞으로 걸려 있는 업무 기록이 얼마나 되나 — 넘기기 전에 보여 준다 */
  private async heldCounts(id: string): Promise<{ label: string; count: number }[]> {
    const where = { employeeId: id };
    const [consult, intake, purchase, brokerage, basic, parking, work, cleaning, expense, approval] =
      await Promise.all([
        this.prisma.consultation.count({ where }),
        this.prisma.purchaseIntake.count({ where }),
        this.prisma.purchaseSettlement.count({ where }),
        this.prisma.brokerageSettlement.count({ where }),
        this.prisma.settlement.count({ where }),
        this.prisma.parkingVehicle.count({ where }),
        this.prisma.workLog.count({ where }),
        this.prisma.cleaningLog.count({ where }),
        this.prisma.vehicleExpenseLog.count({ where }),
        this.prisma.approvalDocument.count({ where }),
      ]);

    return [
      { label: '상담', count: consult },
      { label: '매입', count: intake },
      { label: '매입 정산', count: purchase },
      { label: '알선·수출 정산', count: brokerage },
      { label: '간편 정산', count: basic },
      { label: '주차', count: parking },
      { label: '업무 일지', count: work },
      { label: '청소', count: cleaning },
      { label: '차량비용', count: expense },
      { label: '결재 문서', count: approval },
    ].filter((h) => h.count > 0);
  }

  /** 지우기 전에 — 무엇이 몇 건 걸려 있는지 */
  async heldSummary(id: string) {
    await this.assertExists(id);
    const held = await this.heldCounts(id);
    return { total: held.reduce((s, h) => s + h.count, 0), held };
  }

  private async assertExists(id: string): Promise<void> {
    const exists = await this.prisma.employee.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new NotFoundException('해당 직원을 찾을 수 없습니다.');
  }

  private async assertNotLastAdmin(id: string): Promise<void> {
    const target = await this.prisma.employee.findUnique({ where: { id }, select: { role: true } });
    if (target?.role !== Role.ADMIN) return;

    const adminCount = await this.prisma.employee.count({ where: { role: Role.ADMIN, active: true } });
    if (adminCount <= 1) {
      throw new BadRequestException('마지막 관리자는 권한을 내리거나 비활성화할 수 없습니다.');
    }
  }

  /**
   * 직원 비밀번호를 새로 발급한다 — 대표님·사무장님이 누른다.
   *
   * 이게 없어서 비밀번호를 잊은 직원은 **아무도 손을 못 썼다.** 로그인 화면은
   * "관리자께 말씀하시면 바로 바꿔 드립니다" 라고 안내하는데 그 화면이 없었고,
   * 서버에 들어가 스크립트를 돌리는 것이 유일한 길이었다. 상사에 뿌릴 제품에서
   * 비밀번호 분실은 첫 주에 반드시 생기는 일이다.
   *
   * 새 비밀번호를 **지어서** 준다. 관리자가 직접 정하게 하면 '1234' 가 되거나,
   * 직원에게 받아 적다가 틀린다. 지어 주고 본인이 바꾸게 하는 편이 낫다.
   */
  async resetPassword(id: string, actorId: string): Promise<{ name: string; loginId: string; tempPassword: string }> {
    const employee = await this.prisma.employee.findUnique({
      where: { id },
      select: { id: true, name: true, loginId: true },
    });
    if (!employee) throw new NotFoundException('해당 직원을 찾을 수 없습니다.');
    if (!employee.loginId) {
      throw new BadRequestException(
        `${employee.name}님은 카카오·네이버로 들어오는 계정이라 비밀번호가 없습니다. 그쪽에서 로그인하시면 됩니다.`,
      );
    }
    // 본인 것은 이 길로 바꾸지 않는다 — '비밀번호 변경'은 현재 비밀번호를 확인하고 바꾼다.
    if (employee.id === actorId) {
      throw new BadRequestException('본인 비밀번호는 오른쪽 위 내 이름 > 비밀번호 변경에서 바꿔 주세요.');
    }

    const tempPassword = makeTempPassword();
    await this.prisma.employee.update({
      where: { id },
      data: { passwordHash: await bcrypt.hash(tempPassword, 12) },
    });

    // 남겨 둔다 — 남의 계정 비밀번호를 바꾼 일은 나중에 "누가 그랬나" 를 묻게 되는 일이다.
    this.logger.warn(`${actorId} 가 ${employee.name}(${employee.loginId}) 의 비밀번호를 재발급했습니다.`);
    return { name: employee.name, loginId: employee.loginId, tempPassword };
  }

  private async invalidate(): Promise<void> {
    await this.redis.del(employeeListCacheKey());
  }
}
