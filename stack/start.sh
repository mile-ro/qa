#!/usr/bin/env bash
# 로컬 QA 스택 띄우기 (Git Bash). 끄기: stack/stop.sh
#   DB        qa-pg     localhost:15434  (postgres:17, 계정 t/t/t)
#   백엔드     qa-be     localhost:8080   (BACKEND_IMAGE + QA 시계 /qa/clock, 쓰기 제한 사실상 해제, 관리자 화면 켬)
#   백엔드(제한) qa-be-rl localhost:8081   (같은 DB, 쓰기 제한 분당 3회: 429 케이스 전용, 관리자 화면 꺼짐)
#   가짜 KMS   4599 · 가짜 S3 4600 (python)
#   프론트     localhost:3100 (FE_DIR 의 next dev, /api → 8080)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
FE_DIR="${FE_DIR:?FE_DIR 에 frontend dev 폴더 경로를 넣어 주세요 (예: FE_DIR=../frontend bash stack/start.sh)}"
IMAGE="${BACKEND_IMAGE:-milero-backend:qa1224}"                              # backend dev 로 만든 이미지
# 실제 시각이 12/25 0시를 지났으면 QA 시계의 「reset」을 수집 중(12/24 12:00)으로. 그 전이면 실제 시각 그대로
if [ "$(date -u +%s)" -ge "$(date -u -d 2026-12-24T15:00:00Z +%s)" ]; then QA_RESET_AT="${QA_RESET_AT:-2026-12-24T12:00:00+09:00}"; else QA_RESET_AT="${QA_RESET_AT:-}"; fi
ADMIN_PASSWORD_QA="qa-admin-local"   # 로컬 QA 전용 시험 값(8080 만)
LOG="$HERE/logs"; mkdir -p "$LOG"
WIN_HERE="$(cygpath -w "$HERE")"

docker rm -f qa-pg qa-be qa-be-rl >/dev/null 2>&1 || true
docker run -d --name qa-pg -p 15434:5432 -e POSTGRES_USER=t -e POSTGRES_PASSWORD=t -e POSTGRES_DB=t postgres:17 >/dev/null

python -I "$HERE/fake_kms.py" 4599 >"$LOG/kms.log" 2>&1 &
python -I "$HERE/fake_s3.py" 4600 >"$LOG/s3.log" 2>&1 &

until docker exec qa-pg pg_isready -U t >/dev/null 2>&1; do sleep 1; done

run_be() { # name port limit admin-password
  MSYS_NO_PATHCONV=1 docker run -d --name "$1" -p "$2":8080 \
    -e QA_RESET_AT="$QA_RESET_AT" -e ADMIN_PASSWORD="${4:-}" \
    --add-host milero-qa.s3.localhost:host-gateway --add-host s3.localhost:host-gateway \
    -v "$WIN_HERE\\qaclock-classes:/qa/classes:ro" \
    -e SPRING_DATASOURCE_URL=jdbc:postgresql://host.docker.internal:15434/t \
    -e SPRING_DATASOURCE_USERNAME=t -e SPRING_DATASOURCE_PASSWORD=t \
    -e S3_BUCKET=milero-qa -e AWS_ENDPOINT_URL_S3=http://s3.localhost:4600 \
    -e KMS_KEY_ID=alias/qa -e AWS_ENDPOINT_URL_KMS=http://host.docker.internal:4599 \
    -e AWS_REGION=ap-northeast-2 -e AWS_ACCESS_KEY_ID=x -e AWS_SECRET_ACCESS_KEY=x \
    -e SESSION_COOKIE_SECURE=false -e SWAGGER_ENABLED=true \
    -e RATE_LIMIT_WRITES_PER_MINUTE="$3" \
    -e SHARE_LINK_URL_PREFIX=http://localhost:3100/c/ -e MANAGE_LINK_URL_PREFIX=http://localhost:3100/m/ \
    --entrypoint java "$IMAGE" -XX:MaxRAMPercentage=75 -Dloader.path=/qa/classes \
    -cp app.jar org.springframework.boot.loader.launch.PropertiesLauncher >/dev/null
}
run_be qa-be 8080 1000000 "$ADMIN_PASSWORD_QA"
sleep 8 # 첫 백엔드가 마이그레이션을 끝낸 뒤 두 번째를 띄워요
run_be qa-be-rl 8081 3

if ! curl -s -o /dev/null localhost:3100; then
  (cd "$FE_DIR" && exec npx.cmd next dev -p 3100) >"$LOG/fe.log" 2>&1 &
fi

for p in 8080 8081; do
  i=0; until curl -s "localhost:$p/actuator/health" | grep -q UP; do i=$((i+1)); [ $i -gt 60 ] && { echo "backend $p 안 뜸"; docker logs --tail 40 qa-be; exit 1; }; sleep 2; done
done
i=0; until curl -s -o /dev/null localhost:3100; do i=$((i+1)); [ $i -gt 90 ] && { echo "프론트 안 뜸"; exit 1; }; sleep 2; done
for p in 8080 8081; do curl -s -X POST "localhost:$p/qa/clock?reset=true"; echo; done
echo "QA 스택 준비 완료"
# HOLD=1 이면 가짜 KMS · S3 · 프론트가 이 스크립트와 같이 살아 있어요(백그라운드 실행용)
[ "${HOLD:-0}" = 1 ] && wait
