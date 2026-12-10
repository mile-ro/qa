# 마일로 QA 자동화

멘토님 QA 케이스(12/8, 228개)에 추가 케이스 17개를 더해 **진짜 백엔드에 붙여** 자동으로 돌려요. 결과는 멘토 시트 틀 그대로 `판정 결과` · `안 된 이유`를 채운 엑셀로 나오고, 실패한 화면 테스트는 영상이 남아요.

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
| `tools/` | `make-fixtures.mjs` 테스트 이미지, `report.mjs` 결과 CSV · 실패 영상 모으기, `make-sheet.py` 결과 엑셀 |
| `results/` | 실행 결과(레포에 안 올려요). `milero-qa-결과.xlsx`, `영상/`(실패 영상), `html-*/`(Playwright 보고서) |

## 준비 (처음 한 번)

Windows + Git Bash 기준이에요. Docker, Node 22, Python 3 이 필요해요.

```bash
npm install
npx playwright install chromium webkit

# 1) 백엔드 이미지: mile-ro/backend dev 를 받아서
docker build -t milero-backend:spec .        # backend 폴더에서

# 2) QA 시계 (stack/qaclock-classes 에 이미 컴파일돼 있어요. 고쳤을 때만)
#    javac -parameters -proc:none -d stack/qaclock-classes -cp <백엔드 jar 의 클래스패스> stack/qaclock/com/example/demo/qa/QaClockConfig.java

# 3) 프론트: mile-ro/frontend dev 를 받아서 npm install
```

## 실행

```bash
FE_DIR=../frontend bash stack/start.sh   # 스택 띄우기 (백그라운드로 두려면 HOLD=1)
bash run.sh                               # api·ui 병렬 → clock 한 줄로 → 결과
python -I -X utf8 tools/make-sheet.py     # 결과 엑셀 (results/milero-qa-결과.xlsx)
bash stack/stop.sh                        # 끄기
```

다른 이미지로 돌리려면 `BACKEND_IMAGE=milero-backend:<태그>`.

## 결과

12/10 실행 결과(엑셀 + 실패 영상)는 [Releases](../../releases)에 있어요. 통과 216 · 실패 17 · 수동 확인 10 · 미실행 2.

## 로컬 환경이 실제와 다른 점

- **백엔드**: 실제 이미지(`milero-backend:spec`, backend dev 최신). 코드는 바꾸지 않고, 서버 시각만 QA 시계(`/qa/clock`)를 끼워서 옮겨요(`stack/qaclock`).
- **S3**: 가짜(`stack/fake_s3.py`). 사전 서명 주소의 서명(Content-Type·Content-Length)·만료를 진짜 S3처럼 검사해요. CORS·SSE-KMS·버킷 정책은 실제와 달라서 스테이징에서 따로 봐야 해요.
- **KMS**: 가짜(`stack/fake_kms.py`). 암호화 형식은 실제와 같고(봉투 암호화), 키만 가짜예요. 실패 주입이 돼요.
- **쓰기 제한**: 8080은 사실상 꺼 두고, 429 케이스는 분당 3회로 띄운 8081에서 봐요.
- **지도 타일**: 외부 타일 대신 빈 타일(핀은 그대로 보여요).

## 테스트 작성 규칙

- 테스트 제목 맨 앞에 케이스 번호: `test("[TC-015] 정상 이름과 지역으로 생성", ...)`. 여러 개면 `[TC-016,TC-017]`.
- **기대 결과는 멘토 CSV 문장 그대로** 검사해요. 제품이 다르게 동작하면 테스트를 고치지 말고 실패로 남겨요(영상·로그가 증거).
- 테스트끼리 데이터를 나누지 않아요. 사용자·마일맵은 테스트마다 새로 만들어요(`newOwner`, `newLetter`).
- 서버 시각을 바꾸는 테스트는 `tests/clock/`에만 둬요.
- 자동화가 안 되는 케이스는 `cases/manual*.json`에 이유를 적어요. 결과 CSV에 「수동 확인 필요」로 나와요.
