#!/usr/bin/env bash
# QA 스택 끄기: 컨테이너 3개와 가짜 KMS · S3, 3100 프론트
docker rm -f qa-pg qa-be qa-be-rl >/dev/null 2>&1 || true
for port in 4599 4600 3100; do
  pid=$(netstat -ano | grep -E "[:.]$port .*LISTENING" | awk '{print $NF}' | head -1)
  [ -n "${pid:-}" ] && taskkill //F //T //PID "$pid" >/dev/null 2>&1 || true
done
echo "QA 스택 종료"
