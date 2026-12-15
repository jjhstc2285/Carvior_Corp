import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CurrentUser, type AuthUser } from '../auth/current-user.decorator';
import { Role } from '@prisma/client';

/**
 * 사내 게시판 — 전 직원이 보는 공지.
 *
 * 지금은 텔레그램 공지방으로만 돌린다. 방에 들어온 뒤의 글만 보이고, 지난 공지를 찾으려면
 * 올려 가며 뒤져야 한다. 들어오면 보이는 자리에 남겨 둔다.
 *
 * 읽는 건 전 직원, 쓰는 건 관리자다. 아무나 쓰게 두면 공지가 아니라 게시물이 된다 —
 * 그러면 "그건 공지가 아니라 누가 쓴 글"을 가리는 데 품이 든다.
 *
 * 금액은 여기에도 안 적는다. 전 직원이 보는 자리라는 점은 공지방과 같다.
 */

/*
  글에 넣는 사진.

  차량 사진과 같은 자리(uploads)에 두되 폴더만 따로 쓴다 — Apache 가 /uploads 를 그대로
  내주므로 올린 경로가 곧 보이는 주소가 된다.

  원본 파일명은 안 쓴다. 한글 이름이 깨지고 경로에 넣기 위험한 글자가 섞여 들어온다.

  차량 사진과 달리 지우지 않는다. 공지는 지난 것도 찾아보는 글이라, 한 달 뒤에 사진만
  사라지면 무슨 말인지 모르는 글이 남는다.
*/
const NOTICE_IMG_FOLDER = 'notices';
const MAX_IMG_SIZE = 12 * 1024 * 1024;
const ALLOWED_IMG = /^image\/(jpeg|png|webp|gif|heic|heif)$/;
const IMG_EXT = /\.(jpe?g|png|webp|gif|heic|heif)$/i;


/** 아이폰에서 올리면 종류가 application/octet-stream 으로 오는 일이 있다 — 이름으로도 본다 */
function looksLikeImage(file: { mimetype: string; originalname: string }): boolean {
  return ALLOWED_IMG.test(file.mimetype) || IMG_EXT.test(file.originalname);
}

/** 갈래 — 화면과 같은 말을 쓰게 서버에서 내려준다 */
export const NOTICE_CATEGORIES = ['공지', '업무', '일반'] as const;
export type NoticeCategory = (typeof NOTICE_CATEGORIES)[number];

interface NoticeDto {
  category?: string;
  title?: string;
  body?: string;
  pinned?: boolean;
}

/*
  카비어가 심어 두는 공지.

  검차를 어디서 부르는지는 제품을 쓰는 데 꼭 알아야 하는 길인데, 지금은 홈 구석의
  안내 창 하나에만 있다. 그 창은 일주일 동안 안 보기를 누르면 사라지고, 새로 들어온
  직원은 그 길을 영영 모른다. 쌓이는 자리(공지사항)에도 같이 남긴다.

  상사 관리자가 지우거나 고칠 수 없다(locked). 지워 놓고 "검차 어떻게 부르더라"가
  반복되는 것보다, 한 줄 거슬리는 게 낫다.

  글은 코드에 둔다 — 마이그레이션에 넣어 두면 문구 한 줄 고치는 데 마이그레이션을
  새로 파야 하고, 이미 심긴 상사는 옛 글을 그대로 들고 있게 된다.

  ⚠ 여기 적는 금액은 **카비어가 공개로 받는 값**이다. 이 게시판에 사내 금액(급여·정산)을
    안 적는 규칙과는 다른 이야기다 — 저건 전 직원이 보면 안 되는 값이고, 이건 전 직원이
    알아야 부를 수 있는 값이다.
*/
const CARVIOR_NOTICE_ID = 'carvior-inspection-guide';

const CARVIOR_NOTICE = {
  category: '공지',
  title: '매입 전 출장검차 — 카비어 평가사가 차 있는 곳으로 갑니다',
  body: [
    '<p>차를 매입하시기 전에 <strong>카비어 평가사</strong>를 부르실 수 있습니다. 평가사가 차 있는 곳으로 찾아가 보고, 진단 리포트를 올려 드립니다.</p>',
    '<p><strong>부르는 곳</strong><br />',
    '<a href="https://carvior.store/dealer-inspection" target="_blank" rel="noreferrer">carvior.store/dealer-inspection</a> — 딜러 전용 출장검차입니다. 이 길로 넣으셔야 리포트가 차주가 아니라 <strong>딜러에게</strong> 옵니다.</p>',
    '<p><strong>조합임원 특가</strong><br />',
    '99,000원 · 차급 무관(수입차도 같습니다). 신청하실 때 조합임원이라고 체크해 주세요. 거리에 따라 할증이 붙을 수 있습니다.</p>',
    '<p><strong>맡기신 뒤</strong><br />',
    '왼쪽 <strong>검차 관리</strong>에서 어디까지 갔는지, 누가 가는지, 리포트가 올라왔는지 보실 수 있습니다. 명의이전 등록증 보내기와 법정 성능점검기록부 보관도 같은 자리입니다.</p>',
    '<p style="color:#94a3b8;font-size:12px">카비어가 올린 공지라 지우거나 고칠 수 없습니다.</p>',
  ].join(''),
};
const AUTHOR = { author: { select: { id: true, name: true, position: true } } } as const;

@Injectable()
export class NoticesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 카비어 공지가 이 상사에 있는지 보고, 없으면 심는다(있으면 글만 맞춘다).
   *
   * 왜 읽을 때 하나. 상사 DB 는 상사마다 갈려 있고 새 상사는 언제든 열린다 —
   * 어딘가 한 번 돌리는 일로 두면 그다음에 열린 상사에는 영영 안 들어간다.
   * 번호를 고정해 두어서 두 사람이 동시에 들어와도 한 장만 남는다.
   *
   * 실패해도 던지지 않는다. 공지 한 장 못 심은 것 때문에 게시판 전체가 안 열리면
   * 그게 더 나쁘다.
   */
  private async ensureCarviorNotice(): Promise<void> {
    try {
      const now = await this.prisma.notice.findUnique({
        where: { id: CARVIOR_NOTICE_ID },
        select: { title: true, body: true, pinned: true, locked: true },
      });
      // 이미 같은 글이면 아무것도 안 한다 — 게시판을 열 때마다 쓰면 괜한 쓰기가 쌓인다
      if (
        now &&
        now.title === CARVIOR_NOTICE.title &&
        now.body === CARVIOR_NOTICE.body &&
        now.pinned &&
        now.locked
      ) {
        return;
      }
      await this.prisma.notice.upsert({
        where: { id: CARVIOR_NOTICE_ID },
        create: { id: CARVIOR_NOTICE_ID, ...CARVIOR_NOTICE, pinned: true, locked: true, authorId: null },
        update: { ...CARVIOR_NOTICE, pinned: true, locked: true },
      });
    } catch {
      /* 다음에 다시 해 본다 */
    }
  }

  /** 고정한 글이 먼저, 그다음 최신 순 */
  async list(limit?: number) {
    await this.ensureCarviorNotice();
    return this.prisma.notice.findMany({
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      include: AUTHOR,
      ...(limit && limit > 0 ? { take: limit } : {}),
    });
  }

  async one(id: string) {
    const row = await this.prisma.notice.findUnique({ where: { id }, include: AUTHOR });
    if (!row) throw new NotFoundException('공지를 찾을 수 없습니다.');
    return row;
  }

  private assertWriter(user: AuthUser): void {
    if (user.role !== Role.ADMIN) {
      throw new ForbiddenException('공지는 관리자만 올릴 수 있습니다.');
    }
  }

  private clean(dto: NoticeDto) {
    const category = (dto.category ?? '').trim();
    return {
      category: (NOTICE_CATEGORIES as readonly string[]).includes(category) ? category : '일반',
      title: (dto.title ?? '').trim().slice(0, 120),
      body: (dto.body ?? '').trim(),
      pinned: dto.pinned === true,
    };
  }

  async create(user: AuthUser, dto: NoticeDto) {
    this.assertWriter(user);
    const data = this.clean(dto);
    if (!data.title) throw new ForbiddenException('제목을 적어 주세요.');
    return this.prisma.notice.create({ data: { ...data, authorId: user.id }, include: AUTHOR });
  }

  /** 카비어가 심은 글인가 — 고치는 길과 지우는 길 둘 다 여기서 막는다 */
  private async assertNotLocked(id: string): Promise<void> {
    const row = await this.prisma.notice.findUnique({ where: { id }, select: { locked: true } });
    if (row?.locked) {
      throw new ForbiddenException('카비어가 올린 공지라 고치거나 지울 수 없습니다.');
    }
  }

  async update(user: AuthUser, id: string, dto: NoticeDto) {
    this.assertWriter(user);
    await this.one(id);
    await this.assertNotLocked(id);
    const data = this.clean(dto);
    return this.prisma.notice.update({
      where: { id },
      data: {
        ...(dto.category !== undefined ? { category: data.category } : {}),
        ...(dto.title !== undefined ? { title: data.title } : {}),
        ...(dto.body !== undefined ? { body: data.body } : {}),
        ...(dto.pinned !== undefined ? { pinned: data.pinned } : {}),
      },
      include: AUTHOR,
    });
  }

  async remove(user: AuthUser, id: string) {
    this.assertWriter(user);
    await this.one(id);
    await this.assertNotLocked(id);
    await this.prisma.notice.delete({ where: { id } });
  }
}

@Controller('notices')
export class NoticesController {
  constructor(
    private readonly notices: NoticesService,
    private readonly storage: StorageService,
  ) {}

  /** 갈래 — 화면이 같은 말을 쓰게 내려준다 */
  @Get('categories')
  categories() {
    return NOTICE_CATEGORIES;
  }

  @Get()
  list(@Body() _body: unknown) {
    return this.notices.list();
  }

  /** 글에 넣을 사진 한 장 — 먼저 올려 주소를 받고, 그 주소를 글에 박는다 */
  @Post('images')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_IMG_SIZE, files: 1 },
      fileFilter: (_req, file, cb) => {
        if (!looksLikeImage(file)) {
          cb(new BadRequestException('이미지 파일만 올릴 수 있습니다.'), false);
          return;
        }
        cb(null, true);
      },
    }),
  )
  async upload(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File) {
    // 올리는 것도 쓰는 일이다 — 읽기만 되는 사람이 사진을 쌓아 두면 안 된다
    if (user.role !== Role.ADMIN) throw new ForbiddenException('공지는 관리자만 올릴 수 있습니다.');
    if (!file) throw new BadRequestException('올릴 사진이 없습니다.');
    return { url: await this.storage.save(file, NOTICE_IMG_FOLDER) };
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: NoticeDto) {
    return this.notices.create(user, dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: NoticeDto) {
    return this.notices.update(user, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    await this.notices.remove(user, id);
  }
}

@Module({ controllers: [NoticesController], providers: [NoticesService] })
export class NoticesModule {}
