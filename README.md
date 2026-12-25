# 마일로 QA 자동화

멘토 QA 케이스(`../milero-qa-test-cases-2026-12-08.csv`, 228개)에 추가 케이스 17개를 더해 **진짜 백엔드에 붙여** 자동으로 돌려요. 결과는 멘토 컬럼 그대로 `판정 결과`를 채운 CSV로 나오고, 실패한 화면 테스트는 영상이 남아요.

## 구조

| 경로 | 내용 |
|---|---|
| `cases/cases.json` | 케이스 245개. `TC-001`~`TC-228` = 멘토 CSV 줄 순서, `TC-229`~`TC-245` = 추가(`cases/extra_cases.csv`) |
| `cases/manual*.json` | 자동화할 수 없는 케이스 `{ "TC-xxx": "이유" }` (실기기·실 S3·카카오 SDK 등) |
| `stack/` | 로컬 실행 환경. `start.sh`로 DB·백엔드·가짜 S3/KMS·프론트를 띄워요 |
| `tests/api/` | 서버 계약 테스트(브라우저 없음) |
| `tests/ui/` | 화면 테스트(안드로이드 크롬 크기). 제목에 `@webkit`이 있으면 아이폰 사파리 엔진에서도 돌아요 |
| `tests/clock/` | 서버 시각을 옮기는 테스트(12/25 오픈, 시즌 종료 등). 서버 시계가 하나라 따로 한 줄로 돌려요 |
| `tests/support/` | 공통 도우미(`api.ts` 사용자·마일맵·편지 만들기, `ui.ts` 화면, `infra.ts` DB·시계·KMS 실패 주입) |
| `fixtures/` | 테스트 이미지(`node tools/make-fixtures.mjs`로 다시 만들 수 있어요) |
| `results/` | 실행 결과. `milero-qa-결과.csv`, `영상/`(실패 영상), `html/`(Playwright 보고서) |

## 실행

```bash
FE_DIR=../frontend bash stack/start.sh   # 처음 한 번 (frontend dev 폴더 경로, 백그라운드로 두려면 HOLD=1)
bash run.sh                  # api·ui 병렬 → clock 한 줄로 → 결과 CSV
bash stack/stop.sh           # 끄기
```

- 백엔드 이미지는 backend dev 에서 `git archive HEAD | docker build -t milero-backend:qa1224 -` 로 만들어요. 윈도우 체크아웃을 그대로 빌드하면 `gradlew` 줄바꿈(CRLF) 때문에 실패해요.
- GA 케이스(TC-213~216, TC-219)는 GA ID 를 넣은 dev 서버 3110 이 떠 있어야 돌아요(없으면 건너뜀). 프론트 폴더에서 `cp tsconfig.json tsconfig.ga.json` 뒤 `NEXT_PUBLIC_GA_ID=G-QATEST0001 NEXT_DIST_DIR=.next-qa/3110 NEXT_TSCONFIG=tsconfig.ga.json node node_modules/next/dist/bin/next dev -p 3110`. 끝나면 두 파일을 지워요.

## 최근 결과 (12/25 새벽)

frontend dev 0c3987d · backend dev 5ba2f13(12/24) 기준 307개 테스트. 시트는 `milero-qa-테스트케이스-1225.xlsx`(팀 드라이브)(270개: 통과 268 · 제외 2).
- 제외: TC-208 가로 화면(대응 안 하기로 함, 테스트는 skip), TC-211(명세에 없어 폰 확인 안 하기로 함)
- 성능(TC-241 등)은 로컬 개발 서버에서는 숫자만 남기고, 3초 판정은 운영 빌드에서 `QA_PERF_STRICT=1` 로 해요
- 폰으로만 볼 수 있던 9개(TC-014 · 036 · 037 · 080 · 081 · 171 · 219 · 236 · 241)는 운영에서 직접 확인해 통과
- 새 케이스 TC-270~281: 캐릭터 얼굴 서버 저장, 작성자 수, `/api/me` milemapName, 관리자 화면·휴지통, 「이미 편지를 보냈어요」, 「이미 마일섬이 있어요」, 지운 편지 개봉, 편지 모아 보기·저장

## 로컬 환경이 실제와 다른 점

- **백엔드**: 실제 이미지(`milero-backend:qa1224`, backend dev 최신). 코드는 바꾸지 않고, 서버 시각만 QA 시계(`/qa/clock`)를 끼워서 옮겨요(`stack/qaclock`, `javac --release 25 -parameters` 로 컴파일).
  - 실제 시각이 12/25 0시를 지났으면 `reset` 은 12/24 12:00(수집 중)으로 가요(`QA_RESET_AT`). 분 단위로 맞춰서 쓰기 제한의 분 경계가 실제 시각과 같아요. 응답 `Date` 헤더도 이 시계를 따라서 프론트 시각과 서버 시각이 같아요.
  - 시계를 뒤로 돌리면 시계로 만료를 재는 캐시(작성자 수 1분 캐시)가 몇 분~몇 시간 안 풀려요. 그래서 `run.sh` 는 시작할 때 백엔드를 새로 띄워요.
  - 관리자 화면은 8080 에만 로컬 시험 비밀번호로 켜요(8081 은 꺼서 404 확인용).
- **S3**: 가짜(`stack/fake_s3.py`). 사전 서명 주소의 서명(Content-Type·Content-Length)·만료를 진짜 S3처럼 검사해요. CORS·SSE-KMS·버킷 정책은 실제와 달라서 스테이징에서 따로 봐야 해요.
- **KMS**: 가짜(`stack/fake_kms.py`). 암호화 형식은 실제와 같고(봉투 암호화), 키만 가짜예요. 실패 주입이 돼요.
- **쓰기 제한**: 8080은 사실상 꺼 두고, 429 케이스는 분당 3회로 띄운 8081에서 봐요. 8081 의 시계도 `run.sh` 가 같이 되돌려요.
- **프론트**: `next dev`(개발 모드)라 화면을 두 번 그려서 같은 요청이 두 번 나갈 수 있어요(초안 만들기 등). 운영 빌드에서는 한 번이에요.
- **지도 타일**: 외부 타일 대신 빈 타일(핀은 그대로 보여요).

## 테스트 작성 규칙

- 테스트 제목 맨 앞에 케이스 번호: `test("[TC-015] 정상 이름과 지역으로 생성", ...)`. 여러 개면 `[TC-016,TC-017]`.
- **기대 결과는 멘토 CSV 문장 그대로** 검사해요. 제품이 다르게 동작하면 테스트를 고치지 말고 실패로 남겨요(영상·로그가 증거).
- 테스트끼리 데이터를 나누지 않아요. 사용자·마일맵은 테스트마다 새로 만들어요(`newOwner`, `newLetter`).
- 서버 시각을 바꾸는 테스트는 `tests/clock/`에만 둬요.
- 자동화가 안 되는 케이스는 `cases/manual*.json`에 이유를 적어요. 결과 CSV에 「수동 확인 필요」로 나와요.
