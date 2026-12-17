import { Body, Controller, Delete, Get, HttpCode, Param, ParseBoolPipe, Patch, Post, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { EmployeesService } from './employees.service';
import {
  CreateEmployeeDto,
  SetPlatformOperatorDto,
  SetVehicleEditorDto,
  UpdateEmployeeDto,
  UpdateStatusDto,
} from './dto/employee.dto';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { Roles } from '../auth/roles.decorator';

@Controller('employees')
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  /** 목록은 전 직원이 볼 수 있다(담당자 선택 드롭다운 등에 쓰임). */
  @Get()
  findAll(@Query('includeInactive', new ParseBoolPipe({ optional: true })) includeInactive?: boolean) {
    return this.employees.findAll(includeInactive ?? false);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.employees.findOne(id);
  }

  /**
   * 내 상태 적기 — "🚗 외근 중" 처럼.
   *
   * :id 보다 먼저 선언해야 'me' 가 id 로 잡히지 않는다.
   * 본인 것만 고친다 — 남의 상태를 대신 적으면 그 사람이 말한 게 아니게 된다.
   */
  @Patch('me/status')
  setStatus(@CurrentUser() user: AuthUser, @Body() dto: UpdateStatusDto) {
    return this.employees.setStatus(user.id, dto);
  }

  @Roles(Role.ADMIN)
  @Post()
  create(@Body() dto: CreateEmployeeDto) {
    return this.employees.create(dto);
  }

  @Roles(Role.ADMIN)
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateEmployeeDto) {
    return this.employees.update(id, dto);
  }

  /**
   * 직원 비밀번호 재발급 — 대표님·사무장님만.
   *
   * 비밀번호를 잊은 직원을 상사 안에서 해결하는 자리다. 이게 없으면 전화가 카비어로 온다.
   * 새 비밀번호는 서버가 지어서 **이 응답에만** 실어 보낸다 — 어디에도 저장하지 않는다.
   */
  @Roles(Role.ADMIN)
  @Post(':id/reset-password')
  @HttpCode(200)
  resetPassword(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.employees.resetPassword(id, user.id);
  }

  /** 퇴사 처리 — 실제 삭제가 아니라 비활성화(이력 보존) */
  @Roles(Role.ADMIN)
  @Delete(':id')
  @HttpCode(204)
  async deactivate(@Param('id') id: string) {
    await this.employees.deactivate(id);
  }

  /**
   * 아주 지운다 — 남긴 기록이 하나도 없을 때만.
   *
   * 잘못 만든 계정이나 하루 만에 그만둔 사람까지 목록에 영영 남으면 누가 다니는지
   * 세기가 어려워진다. 그 사람이 올린 기록은 '(퇴사자)' 앞으로 넘기고 사람 줄만 지운다 —
   * 상담·정산·매입은 회사 기록이지 그 사람 것이 아니다.
   */
  @Roles(Role.ADMIN)
  @Delete(':id/hard')
  hardRemove(@Param('id') id: string) {
    return this.employees.hardRemove(id);
  }

  /**
   * 카비어 운영자로 세우거나 내린다 — **이미 운영자인 사람만**.
   *
   * @Roles(Role.ADMIN) 이 붙어 있지만 그것만으로는 모자라서 서비스에서 한 번 더 본다.
   * 상사마다 대표님이 ADMIN 이라, 역할만 보면 남의 상사 대표님이 스스로를 세운다.
   */
  /**
   * 차량 수정 권한을 넘기거나 거둔다 — **대표·사무장만.**
   *
   * @Roles(Role.ADMIN) 만으로는 모자란다. 관리자가 넷보다 많은 상사가 있어서
   * 역할로만 열면 의도보다 넓다. 서비스에서 직급을 한 번 더 본다 —
   * 권한을 넘기는 일 자체가 권한이다.
   */
  @Roles(Role.ADMIN)
  @Patch(':id/vehicle-editor')
  setVehicleEditor(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SetVehicleEditorDto,
  ) {
    return this.employees.setVehicleEditor(user, id, dto.on);
  }

  @Roles(Role.ADMIN)
  @Patch(':id/platform-operator')
  setPlatformOperator(@Param('id') id: string, @Body() dto: SetPlatformOperatorDto) {
    return this.employees.setPlatformOperator(id, dto.on);
  }
}
