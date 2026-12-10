/** 로컬 QA 스택 주소 (stack/start.sh) */
export const API = "http://localhost:8080"; // 백엔드 직접(쓰기 제한 사실상 해제, QA 시계 /qa/clock)
export const API_RL = "http://localhost:8081"; // 쓰기 제한 분당 3회 백엔드(429 케이스 전용)
export const WEB = "http://localhost:3100"; // 프론트 dev 서버(/api → 8080)
export const S3 = "http://127.0.0.1:4600"; // 가짜 S3
export const KMS = "http://127.0.0.1:4599"; // 가짜 KMS

/** 시군구 코드 */
export const REGION = {
  마포구: "11440",
  해운대구: "26350",
  서울중구: "11140",
  부산중구: "26110",
  강남구: "11680",
} as const;

/** 서버 시즌 경계(KST) */
export const OPEN = "2026-12-25T00:00:00+09:00";
export const SEASON_END = "2027-01-01T00:00:00+09:00";
export const CREATE_START = "2026-12-01T00:00:00+09:00";

export const NICKNAMES = ["커비", "소니", "미니", "감자", "신지", "에디", "카일", "카티", "해나", "훈", "데이빗", "미아", "옴마", "감야", "우찬", "카본", "상현", "지니", "뚜뚜", "쳇쳇", "스카이", "테리", "도리", "로보", "아크"];
