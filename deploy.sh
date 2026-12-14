#!/usr/bin/env bash
#
# 배포 스크립트 — 서버에서 실행한다.
#
#   cd ~/carvior-biz && ./deploy.sh
#
# 하는 일: git pull → (변경 시)의존성 설치 → 프론트 빌드·배포 → DB 마이그레이션 → API 빌드·재시작
#
# 옵션:
#   ./deploy.sh --skip-pull     이미 pull 했을 때 건너뛰기
#   ./deploy.sh --front         프론트만 배포
#   ./deploy.sh --api           백엔드만 배포
#
# ⚠ 이 레포는 애니원모터스 시스템(skv1motors.com)에서 포크한 것이다. 그 서버는 카비어
# 것이 아니므로 **절대 거기에 배포하지 않는다.** 아래 두 값과 DATABASE_URL이 카비어
# 서버를 가리키는지 확인하고 쓸 것 — 이 스크립트는 DB 마이그레이션까지 돌린다.

set -euo pipefail

# ⚠ 카비어 서버 값으로 채울 것. 애니원 값(/var/www/skv1motors, anyone-api)을 그대로
# 쓰면 남의 운영 서비스를 덮어쓴다. 도메인이 정해지면 WEB_ROOT를 그 경로로 바꾼다.
WEB_ROOT=${WEB_ROOT:-/var/www/carvior-biz}
PM2_APP=${PM2_APP:-carvior-biz-api}
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

SKIP_PULL=0
DO_FRONT=1
DO_API=1

for arg in "$@"; do
  case "$arg" in
    --skip-pull) SKIP_PULL=1 ;;
    --front) DO_API=0 ;;
    --api) DO_FRONT=0 ;;
    *) echo "알 수 없는 옵션: $arg" >&2; exit 1 ;;
  esac
done

# root로 실행 중이면 sudo가 없어도 되게
SUDO=""
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; fi

log() { printf '\n\033[1;36m▶ %s\033[0m\n' "$1"; }

# package-lock이 바뀌었을 때만 npm ci를 돌린다(매번 돌리면 1분씩 날아감)
hash_of() { [ -f "$1" ] && sha1sum "$1" | cut -d' ' -f1 || echo none; }

FRONT_LOCK_BEFORE=$(hash_of package-lock.json)
API_LOCK_BEFORE=$(hash_of server/package-lock.json)

if [ "$SKIP_PULL" -eq 0 ]; then
  log "코드 받는 중"
  git pull --ff-only
fi

FRONT_LOCK_AFTER=$(hash_of package-lock.json)
API_LOCK_AFTER=$(hash_of server/package-lock.json)

if [ "$DO_FRONT" -eq 1 ]; then
  if [ "$FRONT_LOCK_BEFORE" != "$FRONT_LOCK_AFTER" ] || [ ! -d node_modules ]; then
    log "프론트 의존성 설치"
    npm ci
  fi

  log "프론트 빌드"
  npm run build

  log "프론트 배포 → $WEB_ROOT"
  $SUDO mkdir -p "$WEB_ROOT"
  if command -v rsync >/dev/null 2>&1; then
    # --delete로 예전 해시 파일이 쌓이지 않게 정리한다
    $SUDO rsync -a --delete dist/ "$WEB_ROOT/"
  else
    $SUDO find "$WEB_ROOT" -mindepth 1 -delete
    $SUDO cp -r dist/. "$WEB_ROOT/"
  fi
  $SUDO chmod -R 755 "$WEB_ROOT"
fi

if [ "$DO_API" -eq 1 ]; then
  cd server

  if [ ! -f .env ]; then
    echo "server/.env 가 없습니다. .env.example 을 복사해 먼저 채워주세요." >&2
    exit 1
  fi

  if [ "$API_LOCK_BEFORE" != "$API_LOCK_AFTER" ] || [ ! -d node_modules ]; then
    log "API 의존성 설치"
    npm ci
  fi

  log "Prisma 클라이언트 생성 / 마이그레이션"
  npx prisma generate
  npx prisma migrate deploy

  # 상사마다 DB 가 갈려 있다. 위 한 줄은 DATABASE_URL 이 가리키는 1번 상사만 보므로,
  # 나머지 상사 DB 에도 같은 마이그레이션을 돌려야 한다. 안 돌리면 새 컬럼이 1번에만
  # 생기고, 그 상사가 그 화면을 처음 여는 순간 "Unknown column" 으로 터진다.
  log "상사별 DB 마이그레이션"
  node scripts/migrate-all-tenants.js

  log "API 빌드"
  npm run build

  # 빌드 결과가 없는데 재시작하면 pm2가 MODULE_NOT_FOUND로 끝없이 다시 띄운다.
  # 실제로 그렇게 재시작이 752회까지 올라간 적이 있다 — 없으면 여기서 멈춘다.
  if [ ! -f dist/main.js ]; then
    echo "server/dist/main.js 가 없습니다. 빌드가 실패했으니 재시작하지 않습니다." >&2
    exit 1
  fi

  # 포트를 쥔 고아를 먼저 치운다.
  #
  # pm2 restart 가 옛 프로세스를 못 죽이고 새 프로세스만 띄우는 일이 있었다. 그러면
  # 새 쪽은 EADDRINUSE 로 죽고 옛 쪽이 계속 서빙한다 — pm2 는 "✓" 를 찍고 배포는
  # 성공한 것처럼 보이는데 실제로는 옛 코드가 돈다. 그렇게 26일을 헛돌았다.
  # 그래서 재시작 전에 포트 주인이 누구인지 보고, pm2 가 모르는 놈이면 내린다.
  PORT_NO=${PORT:-$(grep -E '^PORT=' .env 2>/dev/null | tail -1 | cut -d= -f2 | tr -d '"'"'"'[:space:]' || true)}
  PORT_NO=${PORT_NO:-3100}
  PM2_PID=$(pm2 jlist 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const a=JSON.parse(s).find(x=>x.name==='$PM2_APP');process.stdout.write(String(a&&a.pid||0))}catch(e){process.stdout.write('0')}})" 2>/dev/null || echo 0)
  for HOLDER in $(ss -ltnpH "sport = :$PORT_NO" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do
    if [ "$HOLDER" != "$PM2_PID" ]; then
      echo "⚠ pm2 가 모르는 프로세스가 $PORT_NO 포트를 쥐고 있습니다(pid $HOLDER). 내립니다." >&2
      ps -o pid,ppid,etime,cmd -p "$HOLDER" >&2 || true
      kill "$HOLDER" 2>/dev/null || true
      sleep 3
      kill -0 "$HOLDER" 2>/dev/null && { echo "  순순히 안 나가서 강제로 내립니다." >&2; kill -9 "$HOLDER" 2>/dev/null || true; sleep 1; }
    fi
  done

  log "API 재시작"
  if pm2 describe "$PM2_APP" >/dev/null 2>&1; then
    pm2 restart "$PM2_APP" --update-env
  else
    pm2 start ecosystem.config.js
  fi
  pm2 save >/dev/null

  # 진짜로 새 코드가 떴는지 본다.
  #
  # pm2 가 online 이라고 해도 그게 방금 띄운 프로세스라는 보장이 없다. 포트를 쥔
  # 놈이 pm2 가 아는 pid 와 같은지까지 봐야 배포가 먹었다고 말할 수 있다.
  sleep 6
  NEW_PID=$(pm2 jlist 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const a=JSON.parse(s).find(x=>x.name==='$PM2_APP');process.stdout.write(String(a&&a.pid||0))}catch(e){process.stdout.write('0')}})" 2>/dev/null || echo 0)
  HOLDER_NOW=$(ss -ltnpH "sport = :$PORT_NO" 2>/dev/null | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  if [ -n "$HOLDER_NOW" ] && [ "$HOLDER_NOW" = "$NEW_PID" ]; then
    log "확인: $PORT_NO 포트를 방금 띄운 프로세스가 쥐었습니다(pid $NEW_PID)"
  else
    echo "⚠ 배포가 먹지 않았습니다. $PORT_NO 포트 주인=${HOLDER_NOW:-없음}, pm2 가 아는 pid=$NEW_PID" >&2
    echo "  pm2 logs $PM2_APP --lines 50 으로 EADDRINUSE 인지 확인하십시오." >&2
    exit 1
  fi

  cd "$ROOT_DIR"
fi

log "완료"
pm2 list 2>/dev/null || true
echo
echo "확인: ${SITE_URL:-<도메인 미정 — SITE_URL 환경변수로 지정>}  (브라우저에서 Ctrl+Shift+R 로 강력 새로고침)"
