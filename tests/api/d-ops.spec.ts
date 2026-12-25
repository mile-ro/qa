import { expect, request, test } from "@playwright/test";
import { Actor, newLetter, newOwner, upload } from "../support/api";
import { API, API_RL, REGION, WEB } from "../support/env";
import { sql } from "../support/infra";
import { attachJson, fixtureBytes, kmsFailOneCall, percentile, randomIp, report, waitForFreshMinute, waitNextMinute } from "../support/d-helpers";

const letterData = (id: number) => sql(`select letter_data::text from letters where letter_id = ${id}`)[0];

/** 8080 에서 만든 사용자의 쿠키를 그대로 들고 8081(쓰기 제한 분당 3회)에 붙는 사용자. 세션은 DB 에 있어서 두 서버가 같이 알아봐요 */
async function onRateLimited(actor: Actor, ip: string, label = "rl") {
  const token = await actor.cookie();
  const ctx = await request.newContext({ baseURL: API_RL, extraHTTPHeaders: { "X-Forwarded-For": ip, ...(token ? { Cookie: `session=${token}` } : {}) } });
  return new Actor(ctx, label);
}

test.describe("저장·운영 계약 (API)", () => {
  test("[TC-220] 본문과 사진 메타데이터는 DB 에 암호문으로 저장되고 앱으로는 원래 값이 돌아온다", async () => {
    const { map } = await newOwner("QA암호");
    const content = "QA-암호화-072";
    const { b, letterId } = await newLetter(map.milemapId, { content, region: REGION.해운대구 });
    const up = await upload(b, letterId, "LETTER_PHOTO", fixtureBytes("snow.jpg"), "image/jpeg");
    expect(up.put).toBe(200);
    const layout = { x: 0.25, y: -0.1, scale: 1.5 };
    expect((await b.patch(letterId, { photoKey: up.key, photoLayout: layout })).status).toBe(204);

    const raw = letterData(letterId);
    await attachJson("letter_data(DB 원문)", raw);
    const stored = JSON.parse(raw);
    expect(stored, "봉투 암호화 형식 {v,kid,edk,iv,ct}").toMatchObject({ v: 1 });
    for (const k of ["kid", "edk", "iv", "ct"]) expect(typeof stored[k] === "string" && stored[k].length > 0, `${k} 칸`).toBe(true);
    expect(raw, "DB 에 본문 평문이 보이면 안 됨").not.toContain(content);
    expect(raw, "DB 에 사진 키 평문이 보이면 안 됨").not.toContain(up.key);
    expect(raw).not.toContain('"scale"');

    // 앱을 통해(쓴 사람 권한) 원래 값 복원. 받는 사람 개봉 왕복은 tests/clock/d-open.spec.ts
    const g = await b.getLetter(letterId);
    expect(g.status).toBe(200);
    expect(g.body.content).toBe(content);
    expect(g.body.photo?.layout).toEqual(layout);
    expect(g.body.photo?.url).toContain(`letters/${letterId}/photo/`);
  });

  test("[TC-221] KMS 암호화·복호화 실패 시 성공으로 응답하지 않고 기존 암호문을 지키며, 정상화 뒤 다시 저장·조회된다", async () => {
    const { map } = await newOwner("QA키장애");
    const { b, letterId } = await newLetter(map.milemapId, { content: "처음 본문", region: REGION.마포구 });
    const before = letterData(letterId);

    // 저장 중 암호화(GenerateDataKey) 실패
    let inj = await kmsFailOneCall("GenerateDataKey");
    const failed = await b.patch(letterId, { content: "바뀐 본문" });
    await inj.cleanup();
    expect(failed.status, "KMS 실패인데 성공(204)으로 응답하면 안 됨").toBeGreaterThanOrEqual(500);
    expect(letterData(letterId), "실패한 저장이 기존 암호문을 바꾸거나 지우면 안 됨").toBe(before);
    expect((await b.getLetter(letterId)).body.content).toBe("처음 본문");

    // 정상화 뒤 현재 본문 다시 저장
    expect((await b.patch(letterId, { content: "바뀐 본문" })).status).toBe(204);
    expect((await b.getLetter(letterId)).body.content).toBe("바뀐 본문");

    // 읽기 중 복호화(Decrypt) 실패 → 오류, 정상화 뒤 같은 편지를 다시 읽음 (12/25 개봉 경로는 clock/d-open.spec.ts)
    const saved = letterData(letterId);
    inj = await kmsFailOneCall("Decrypt");
    const readFail = await b.getLetter(letterId);
    await inj.cleanup();
    expect(readFail.status).toBeGreaterThanOrEqual(500);
    expect(readFail.text).not.toContain("바뀐 본문");
    expect(letterData(letterId), "읽기 실패가 암호문을 바꾸면 안 됨").toBe(saved);
    const again = await b.getLetter(letterId);
    expect(again.status).toBe(200);
    expect(again.body.content).toBe("바뀐 본문");
  });

  test("[TC-222] 사용자별 정보·관리 토큰이 있는 응답은 Cache-Control: no-store", async () => {
    const { a, map, token } = await newOwner("QA캐시");
    const { b, letterId } = await newLetter(map.milemapId, { content: "캐시 QA", region: REGION.마포구, seal: true });
    const friend = await Actor.fresh("friend");

    const created = await (async () => {
      const o = await Actor.fresh("owner2");
      await o.session();
      return o.createMap("QA캐시2");
    })();
    const checks: [string, Awaited<ReturnType<Actor["me"]>>][] = [
      ["POST /api/milemaps (관리 링크 원문)", created],
      ["GET /api/me (주인)", await a.me()],
      ["GET /api/me (친구)", await b.me()],
      ["GET /api/milemaps/{id} (주인)", await a.getMap(map.milemapId)],
      ["GET /api/milemaps/{id} (쿠키 없음)", await friend.getMap(map.milemapId)],
      ["GET /api/letters/{id} (쓴 사람)", await b.getLetter(letterId)],
      ["POST /api/milemaps/sessions (복구 성공)", await (await Actor.fresh("lost")).recover(token)],
    ];
    const renewed = await a.renewLink(map.milemapId);
    checks.push(["POST /api/milemaps/{id}/manage-link (새 링크)", renewed]);
    const rows = checks.map(([name, r]) => ({ name, status: r.status, cacheControl: r.headers["cache-control"] ?? null }));
    await attachJson("응답 헤더", rows);
    for (const row of rows) {
      expect.soft(row.status, `${row.name} 상태`).toBeLessThan(300);
      expect.soft(row.cacheControl ?? "", `${row.name} 에 no-store 가 없음`).toContain("no-store");
    }
    expect(test.info().errors).toHaveLength(0);
  });

  test("[TC-223] 쓰기 IP별 분당 한도: 초과 시 429 TOO_MANY_REQUESTS + Retry-After, 다른 IP와 다음 분은 정상", async () => {
    test.setTimeout(150_000);
    await waitForFreshMinute(20);
    const ipA = randomIp();
    const a = await Actor.fresh("rl-a", API_RL, ipA);
    const s = [await a.session(), await a.session(), await a.session()];
    expect(s.map((r) => r.status), "한도(3회)까지는 정상").toEqual([201, 200, 200]);
    const over = await a.session();
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("TOO_MANY_REQUESTS");
    const retryAfter = Number(over.headers["retry-after"]);
    report("Retry-After", retryAfter, "s");
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);

    const other = await Actor.fresh("rl-b", API_RL, randomIp());
    expect((await other.session()).status, "다른 IP 는 영향 없음").toBe(201);

    await waitNextMinute();
    expect((await a.session()).status, "다음 분 첫 쓰기는 정상").toBe(200);
  });

  test("[TC-224] 쓰기 한도에 걸린 IP 에서도 지도 조회와 편지 열기는 제한을 받지 않는다(열기는 429 가 아님)", async () => {
    test.setTimeout(90_000);
    const { a, map } = await newOwner("QA열기제한");
    const { letterId } = await newLetter(map.milemapId, { content: "열기 QA", region: REGION.마포구, seal: true });
    await waitForFreshMinute(20);
    const rl = await onRateLimited(a, randomIp());
    const writes = [await rl.session(), await rl.session(), await rl.session(), await rl.session()];
    expect(writes.map((w) => w.status), "정상 쓰기 3번 뒤 4번째는 429(제한 도달)").toEqual([200, 200, 200, 429]);

    const view = await rl.getMap(map.milemapId);
    expect(view.status, "GET 지도는 제한 밖").toBe(200);
    expect(view.body.isOwner).toBe(true);
    const open = await rl.open(letterId);
    expect(open.status, "편지 열기는 쓰기 제한에서 빠져야 함").not.toBe(429);
    // 8081 은 QA 시계가 안 붙어 지금(12/9)이라 409 NOT_YET_ARRIVED 가 정상. 429 가 아니라 컨트롤러까지 닿았다는 뜻
    expect(open.body.code).toBe("NOT_YET_ARRIVED");
    expect((await rl.session()).status, "제한은 여전히 유지").toBe(429);
  });

  test("[TC-225] 같은 IP 의 여러 명이 동시에 자동저장해도 막히지 않고, 생성 한도는 유지된다", async () => {
    test.setTimeout(90_000);
    const { map } = await newOwner("QA같은와이파이");
    // 준비(세션·초안)는 8080 에서. 저장만 같은 IP 로 8081(분당 3회)에 보내요
    const writers = await Promise.all([1, 2, 3, 4].map(() => newLetter(map.milemapId)));
    await waitForFreshMinute(20);
    const wifi = randomIp();
    const rls = await Promise.all(writers.map((w, i) => onRateLimited(w.b, wifi, `wifi-${i}`)));
    const saves = await Promise.all(rls.map((r, i) => r.patch(writers[i].letterId, { content: `같은 와이파이 ${i + 1}` })));
    const statuses = saves.map((s) => s.status);
    await attachJson("자동저장 상태(4명, 같은 IP, 한도 3/분)", statuses);
    // 자동 저장은 일반 한도에 세지 않아요(backend#81). 일반 쓰기는 여전히 분당 3번 → 4번째는 429
    const general = [];
    for (let i = 0; i < 4; i++) general.push((await rls[0].session()).status);
    expect.soft(general, "일반 쓰기 한도는 그대로(3번 뒤 429)").toEqual([200, 200, 200, 429]);
    expect(
      statuses,
      "자동저장(PATCH)은 따로 분당 300번까지(backend#81). 같은 IP 4명이 저장해도 막히면 안 됨",
    ).toEqual([204, 204, 204, 204]);
  });

  test("[TC-226] 로컬(개발) 환경: 랜딩과 API 가 같은 출처로 연결되고 Swagger 는 SWAGGER_ENABLED=true 에서만 보인다", async () => {
    const web = await request.newContext({ baseURL: WEB });
    const landing = await web.get("/");
    expect(landing.status()).toBe(200);
    expect(await landing.text()).toContain("마일");
    const me = await web.get("/api/me", { failOnStatusCode: false });
    expect(me.status(), "같은 출처 /api 가 백엔드로 연결(쿠키 없으면 401 NO_SESSION)").toBe(401);
    expect((await me.json()).code).toBe("NO_SESSION");

    const be = await request.newContext({ baseURL: API });
    const ui = await be.get("/api/swagger-ui.html");
    expect(ui.status()).toBe(200);
    expect((await ui.text()).toLowerCase()).toContain("swagger");
    const docs = await be.get("/api/docs");
    expect(docs.status()).toBe(200);
    const spec = await docs.json();
    expect(Object.keys(spec.paths)).toContain("/api/milemaps/{milemapId}");
    // 운영(SWAGGER_ENABLED 미설정)에서 꺼지는지는 cases/manual-d.json (실제 배포본에서 확인)
  });

  test("[TC-227] 서버 오류 응답에 토큰 원문·스택 트레이스·본문이 없다", async () => {
    const { map } = await newOwner("QA에러");
    const marker = "QA-에러-072";
    const { b, letterId } = await newLetter(map.milemapId, { content: marker, region: REGION.마포구 });

    // 5xx 주입(KMS 복호화 실패)
    const inj = await kmsFailOneCall("Decrypt");
    const r500 = await b.getLetter(letterId);
    await inj.cleanup();
    expect(r500.status).toBe(500);
    expect(Object.keys(r500.body ?? {}).sort()).toEqual(["code", "message"]);
    expect(r500.body.code).toBe("INTERNAL_ERROR");
    expect(r500.body.message).toMatch(/다시 시도/);
    for (const leak of [marker, "Exception", "at com.", "kms", "KMS", "trace", "letter_data"]) expect(r500.text, `오류 응답에 ${leak}`).not.toContain(leak);
    expect((await b.getLetter(letterId)).status, "다시 시도하면 정상").toBe(200);

    // 잘못된 관리 토큰: 토큰 원문을 되돌려 주지 않아요
    const fakeToken = "QA-에러-072-token-0123456789abcdef";
    const bad = await (await Actor.fresh()).recover(fakeToken);
    expect(bad.status).toBe(404);
    expect(bad.text).not.toContain(fakeToken);
    expect(bad.text).not.toContain("Exception");

    // 깨진 JSON(400)도 내부 정보 없이
    const broken = await b.call("PATCH", `/api/letters/${letterId}`, "{\"content\": \"" + marker, { "Content-Type": "application/json" });
    expect(broken.status).toBe(400);
    expect(broken.text).not.toContain(marker);
    expect(broken.text).not.toMatch(/Exception|at com\.|jackson/i);
  });
});

test.describe("성능·모니터링 (API)", () => {
  test("[TC-242] GET /api/milemaps/{id} · GET /api/me p95 300ms 이하 (편지 20통, 각 30회)", async () => {
    test.setTimeout(180_000);
    const { a, map } = await newOwner("QA성능");
    for (let i = 0; i < 20; i += 5) {
      await Promise.all([0, 1, 2, 3, 4].map((k) => newLetter(map.milemapId, { content: `성능 ${i + k}`, region: REGION.해운대구, seal: true })));
    }
    const first = await a.getMap(map.milemapId);
    expect(first.body.letterCount).toBe(20);
    const time = async (fn: () => Promise<{ status: number }>) => {
      const t = performance.now();
      const r = await fn();
      expect(r.status).toBe(200);
      return performance.now() - t;
    };
    for (let i = 0; i < 3; i++) { await a.getMap(map.milemapId); await a.me(); } // 예열
    const mapT: number[] = [];
    const meT: number[] = [];
    for (let i = 0; i < 30; i++) {
      mapT.push(await time(() => a.getMap(map.milemapId)));
      meT.push(await time(() => a.me()));
    }
    const sum = {
      map: { p50: percentile(mapT, 0.5), p95: percentile(mapT, 0.95), max: Math.max(...mapT) },
      me: { p50: percentile(meT, 0.5), p95: percentile(meT, 0.95), max: Math.max(...meT) },
    };
    await attachJson("응답 시간(ms)", { ...sum, mapT, meT });
    report("GET milemaps p95", sum.map.p95);
    report("GET milemaps p50", sum.map.p50);
    report("GET me p95", sum.me.p95);
    report("GET me p50", sum.me.p50);
    expect.soft(sum.map.p95, "마일맵 보기 p95").toBeLessThanOrEqual(300);
    expect(sum.me.p95, "내 상태 p95").toBeLessThanOrEqual(300);
  });
});

