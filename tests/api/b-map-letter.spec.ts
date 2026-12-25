import { expect, test } from "@playwright/test";
import { Actor, MISSING_UUID, newLetter, newOwner, upload } from "../support/api";
import { NICKNAMES, REGION } from "../support/env";
import { expireSessionByToken, userIdOfSession } from "../support/infra";
import { hideLetter, letterCountOfUser, lettersOfMap } from "../support/b-helpers";
import fs from "node:fs";
import path from "node:path";

const KST = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?\+09:00$/;

test.describe("지도·핀·친구 방문 (API)", () => {
  test("[TC-062] 봉인 편지만 letterCount·핀에 반영(초안·숨김 제외)", async () => {
    const { a, map } = await newOwner("민지");
    const l1 = await newLetter(map.milemapId, { content: "L1", region: REGION.마포구, seal: true });
    const l2 = await newLetter(map.milemapId, { content: "L2", region: REGION.해운대구, seal: true });
    await newLetter(map.milemapId, { content: "L3 초안", region: REGION.강남구 });
    const l4 = await newLetter(map.milemapId, { content: "L4 숨김", region: REGION.강남구, seal: true });
    hideLetter(l4.letterId);
    const b = await Actor.fresh();
    for (const [who, r] of [["주인", await a.getMap(map.milemapId)], ["친구", await b.getMap(map.milemapId)]] as const) {
      expect(r.status, who).toBe(200);
      expect(r.body.letterCount, `${who} letterCount`).toBe(2);
      expect(r.body.pins.map((p: any) => p.senderNickname), `${who} 핀`).toEqual([l1.nickname, l2.nickname]);
    }
  });

  test("[TC-063] 핀은 출발 시군구·봉인 순서·KST 시각·오브제", async () => {
    const { a, map } = await newOwner("민지", REGION.강남구);
    const first = await newLetter(map.milemapId, { content: "첫째", region: REGION.해운대구, design: "TREE", seal: true });
    const second = await newLetter(map.milemapId, { content: "둘째", region: REGION.마포구, design: "GIFT", seal: true });
    const r = await a.getMap(map.milemapId);
    expect(r.body.pins).toHaveLength(2);
    const [p1, p2] = r.body.pins;
    expect(p1).toMatchObject({ senderNickname: first.nickname, departureSigunguCode: REGION.해운대구, envelopeDesign: "TREE", letterId: first.letterId });
    expect(p2).toMatchObject({ senderNickname: second.nickname, departureSigunguCode: REGION.마포구, envelopeDesign: "GIFT", letterId: second.letterId });
    expect(p1.departedAt).toMatch(KST);
    expect(p2.departedAt).toMatch(KST);
    expect(Date.parse(p1.departedAt)).toBeLessThanOrEqual(Date.parse(p2.departedAt));
    // 봉인 시각과 같은 값
    const g1 = await first.b.getLetter(first.letterId);
    expect(g1.body.sealedAt).toMatch(KST);
    expect(Date.parse(g1.body.sealedAt)).toBe(Date.parse(p1.departedAt));
  });

  test("[TC-066] 다른 마일맵 주인 B가 A 지도를 봐도 A 주인이 되지 않음", async () => {
    const A = await newOwner("민지");
    const B = await newOwner("지수", REGION.해운대구);
    const r = await B.a.getMap(A.map.milemapId);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: "민지", isOwner: false, shareUrl: null });
    expect((await B.a.me()).body.milemapId).toBe(B.map.milemapId);
    expect((await A.a.getMap(A.map.milemapId)).body.isOwner).toBe(true);
  });

  test("[TC-069] 지도 응답 공개 범위: 주인만 isOwner·shareUrl·letterId, 본문·사진 없음", async () => {
    const { a, map } = await newOwner("민지");
    const l = await newLetter(map.milemapId, { content: "비밀 본문 069", region: REGION.해운대구 });
    const bytes = fs.readFileSync(path.join(__dirname, "../../fixtures/snow.jpg"));
    const up = await upload(l.b, l.letterId, "LETTER_PHOTO", bytes, "image/jpeg");
    expect((await l.b.patch(l.letterId, { photoKey: up.key })).status).toBe(204);
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    const friend = await Actor.fresh();
    await friend.session();
    const anon = await Actor.fresh();
    const ra = await a.getMap(map.milemapId);
    expect(ra.body.isOwner).toBe(true);
    expect(ra.body.shareUrl).toContain(`/c/${map.milemapId}`);
    expect(ra.body.pins[0].letterId).toBe(l.letterId);
    for (const [who, r] of [["친구", await friend.getMap(map.milemapId)], ["무세션", await anon.getMap(map.milemapId)]] as const) {
      expect(r.status, who).toBe(200);
      expect(r.body.isOwner, who).toBe(false);
      expect(r.body.shareUrl, who).toBeNull();
      expect(r.body.pins[0].letterId, who).toBeNull();
    }
    for (const r of [ra, await friend.getMap(map.milemapId), await anon.getMap(map.milemapId)]) {
      expect(r.text).not.toContain("비밀 본문 069");
      expect(r.text).not.toContain("/photo/");
      expect(JSON.stringify(r.body.pins[0])).not.toMatch(/content|photo/i);
    }
  });

  test("[TC-074] 만료 쿠키·쿠키 없음 모두 지도 조회 200, isOwner=false", async () => {
    const { a, map } = await newOwner("민지");
    expireSessionByToken((await a.cookie())!);
    const r = await a.getMap(map.milemapId);
    expect(r.status).toBe(200);
    expect(r.body.isOwner).toBe(false);
    const anon = await Actor.fresh();
    const r2 = await anon.getMap(map.milemapId);
    expect(r2.status).toBe(200);
    expect(r2.body.isOwner).toBe(false);
  });
});

test.describe("편지 시작·랜덤 닉네임 (API)", () => {
  test("[TC-083] 세션 만든 방문자의 첫 초안은 201과 풀의 닉네임", async () => {
    const { map } = await newOwner();
    const b = await Actor.fresh();
    expect((await b.session()).status).toBe(201);
    const r = await b.createLetter({ milemapId: map.milemapId });
    expect(r.status).toBe(201);
    expect(NICKNAMES).toContain(r.body.senderNickname);
  });

  test("[TC-084] 기존 초안 재진입은 200, 같은 편지 ID와 본문", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId, { content: "이어 쓰기 QA" });
    const again = await b.createLetter({ milemapId: map.milemapId });
    expect(again.status).toBe(200);
    expect(again.body.letterId).toBe(letterId);
    expect((await b.getLetter(letterId)).body.content).toBe("이어 쓰기 QA");
    expect(lettersOfMap(map.milemapId)).toHaveLength(1);
  });

  test("[TC-085] 같은 세션의 초안 생성 동시 호출 → 초안은 하나", async () => {
    const { map } = await newOwner();
    const b = await Actor.fresh();
    await b.session();
    const rs = await Promise.all([1, 2, 3].map(() => b.createLetter({ milemapId: map.milemapId })));
    expect(rs.map((r) => r.status).sort(), JSON.stringify(rs.map((r) => [r.status, r.body]))).toEqual([200, 200, 201]);
    expect(new Set(rs.map((r) => r.body.letterId)).size).toBe(1);
    expect(lettersOfMap(map.milemapId).filter((l) => l.status === "DRAFT")).toHaveLength(1);
  });

  test("[TC-086] 한 방문자가 지도 두 곳에 쓰면 초안·본문이 따로", async () => {
    const A = await newOwner("에이");
    const C = await newOwner("씨");
    const b = await Actor.fresh();
    await b.session();
    const la = await newLetter(A.map.milemapId, { actor: b, content: "A용" });
    const lc = await newLetter(C.map.milemapId, { actor: b, content: "C용" });
    expect(la.letterId).not.toBe(lc.letterId);
    const ra = await b.createLetter({ milemapId: A.map.milemapId });
    const rc = await b.createLetter({ milemapId: C.map.milemapId });
    expect([ra.status, rc.status]).toEqual([200, 200]);
    expect(ra.body.letterId).toBe(la.letterId);
    expect(rc.body.letterId).toBe(lc.letterId);
    expect((await b.getLetter(la.letterId)).body.content).toBe("A용");
    expect((await b.getLetter(lc.letterId)).body.content).toBe("C용");
  });

  // 12/24 backend#101: 한 사람(같은 세션)은 한 마일섬에 한 통만. 두 번째 초안은 409 ALREADY_WROTE
  test("[TC-087] 봉인 뒤 같은 섬에 다시 쓰면 409 ALREADY_WROTE, 기존 편지 보존, 지도 수 그대로", async () => {
    const { a, map } = await newOwner();
    const first = await newLetter(map.milemapId, { content: "첫 편지", region: REGION.해운대구, seal: true });
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    const r = await first.b.createLetter({ milemapId: map.milemapId });
    expect(r.status, r.text).toBe(409);
    expect(r.body).toMatchObject({ code: "ALREADY_WROTE", message: "이 마일맵에는 이미 편지를 보냈습니다." });
    const old = await first.b.getLetter(first.letterId);
    expect(old.body).toMatchObject({ content: "첫 편지", status: "SEALED" });
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(lettersOfMap(map.milemapId).filter((l) => l.status === "DRAFT"), "새 초안이 생기지 않음").toHaveLength(0);
  });

  test("[TC-089,TC-090] 25통은 서로 다른 풀 이름, 26번째도 성공, 소진 뒤 다시 뽑기는 직전 이름과 다름", async () => {
    test.setTimeout(180_000);
    const { map } = await newOwner();
    const names: string[] = [];
    let last!: Awaited<ReturnType<typeof newLetter>>;
    for (let i = 0; i < 26; i++) {
      last = await newLetter(map.milemapId);
      names.push(last.nickname);
    }
    const first25 = names.slice(0, 25);
    expect(new Set(first25).size, `1~25 이름: ${first25.join(",")}`).toBe(25);
    for (const n of first25) expect(NICKNAMES).toContain(n);
    expect(NICKNAMES, "26번째 이름").toContain(names[25]);
    // TC-090: 풀 소진 상태에서 대상 초안 다시 뽑기
    let prev = names[25];
    for (let i = 0; i < 5; i++) {
      const r = await last.b.nickname(last.letterId);
      expect(r.status).toBe(200);
      expect(NICKNAMES).toContain(r.body.senderNickname);
      expect(r.body.senderNickname, `다시 뽑기 ${i + 1}회: 직전 이름과 같음`).not.toBe(prev);
      expect((await last.b.getLetter(last.letterId)).body.senderNickname).toBe(r.body.senderNickname);
      prev = r.body.senderNickname;
    }
  });

  test("[TC-091] 여러 방문자가 동시에 초안·다시 뽑기 → 각자 저장된 닉네임을 받음", async () => {
    const { map } = await newOwner();
    const visitors = await Promise.all([0, 1, 2, 3, 4].map(async () => {
      const b = await Actor.fresh();
      await b.session();
      return b;
    }));
    const created = await Promise.all(visitors.map((b) => b.createLetter({ milemapId: map.milemapId })));
    created.forEach((r) => expect(r.status).toBe(201));
    const rerolled = await Promise.all(visitors.map((b, i) => b.nickname(created[i].body.letterId)));
    for (let i = 0; i < visitors.length; i++) {
      expect(rerolled[i].status).toBe(200);
      const g = await visitors[i].getLetter(created[i].body.letterId);
      expect(g.body.senderNickname).toBe(rerolled[i].body.senderNickname);
    }
    const all = rerolled.map((r) => r.body.senderNickname);
    // 12/16 명세 7장 7): 동시에 만들면 이름이 겹칠 수 있고, 겹쳐도 실패가 아니에요. 몇 건 겹쳤는지만 남겨요
    test.info().annotations.push({ type: "닉네임 중복", description: `동시 뽑기 결과 ${all.join(",")} (중복 ${all.length - new Set(all).size}건, 명세상 허용)` });
  });

  test("[TC-256] 랜드마크 해금 점수: 서울 10명 10통 + 수원 장안·권선 각 1통 → 주인·친구 모두 unlockScore 3", async () => {
    test.setTimeout(120_000);
    const { a, map } = await newOwner("QA해금", REGION.마포구);
    // 서울은 구가 달라도 한 시·군, 수원 장안구·권선구는 수원시 하나. 서울은 보낸 사람이 10명이라 1점 더
    const seoul = [REGION.마포구, REGION.강남구, REGION.서울중구];
    for (let i = 0; i < 10; i++) await newLetter(map.milemapId, { content: `서울 ${i + 1}`, region: seoul[i % 3], seal: true });
    await newLetter(map.milemapId, { content: "수원 장안", region: "41111", seal: true });
    await newLetter(map.milemapId, { content: "수원 권선", region: "41113", seal: true });
    // 봉인하지 않은 초안은 세지 않아요
    await newLetter(map.milemapId, { content: "초안", region: REGION.해운대구 });
    const owner = await a.getMap(map.milemapId);
    const friend = await (await Actor.fresh("friend")).getMap(map.milemapId);
    expect(owner.status).toBe(200);
    expect(friend.status).toBe(200);
    expect(owner.body.letterCount, "봉인한 12통만 셈").toBe(12);
    expect(owner.body.unlockScore, "주인").toBe(3);
    expect(friend.body.unlockScore, "친구도 같은 값").toBe(3);
  });

  test("[TC-092] 주인이 자기 지도에 초안 생성 → 403 MAILBOX_OWNER_CANNOT_WRITE, 초안 없음", async () => {
    const { a, map } = await newOwner();
    const r = await a.createLetter({ milemapId: map.milemapId });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("MAILBOX_OWNER_CANNOT_WRITE");
    expect(lettersOfMap(map.milemapId)).toHaveLength(0);
  });

  test("[TC-093] 없는 UUID·잘못된 ID → 404 MAILBOX_NOT_FOUND, 초안 없음", async () => {
    const b = await Actor.fresh();
    await b.session();
    for (const id of [MISSING_UUID, "qa-missing"]) {
      const r = await b.createLetter({ milemapId: id });
      expect(r.status, id).toBe(404);
      expect(r.body.code, id).toBe("MAILBOX_NOT_FOUND");
    }
    expect(letterCountOfUser(userIdOfSession((await b.cookie())!)!)).toBe(0);
  });

  test("[TC-095] 초안 조회: 작성자 200, 다른 사용자 403 NOT_LETTER_OWNER, 익명 401 NO_SESSION", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId, { content: "작성자만 보는 초안" });
    const rb = await b.getLetter(letterId);
    expect(rb.status).toBe(200);
    expect(rb.body.content).toBe("작성자만 보는 초안");
    const c = await Actor.fresh();
    await c.session();
    const rc = await c.getLetter(letterId);
    expect(rc.status).toBe(403);
    expect(rc.body.code).toBe("NOT_LETTER_OWNER");
    expect(rc.text).not.toContain("작성자만 보는 초안");
    const anon = await Actor.fresh();
    const rn = await anon.getLetter(letterId);
    expect(rn.status).toBe(401);
    expect(rn.body.code).toBe("NO_SESSION");
  });

  test("[TC-096] 봉인 뒤 닉네임 변경 → 409 ALREADY_SEALED, 기존 닉네임 유지", async () => {
    const { a, map } = await newOwner();
    const { b, letterId, nickname } = await newLetter(map.milemapId, { content: "봉인", region: REGION.해운대구, seal: true });
    const r = await b.nickname(letterId);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ALREADY_SEALED");
    expect((await b.getLetter(letterId)).body.senderNickname).toBe(nickname);
    expect((await a.getMap(map.milemapId)).body.pins[0].senderNickname).toBe(nickname);
  });

  test("[TC-098] milemapId 없이 초안 생성 → 403 DISTANCE_LETTER_CLOSED, 초안 없음", async () => {
    const b = await Actor.fresh();
    await b.session();
    const r = await b.createLetter({});
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("DISTANCE_LETTER_CLOSED");
    expect(letterCountOfUser(userIdOfSession((await b.cookie())!)!)).toBe(0);
  });

  test("[TC-099] 초안 생성 입력 검증: 길이 초과·깨진 JSON 400 INVALID_REQUEST, 배열 꾸미기 400 INVALID_ENVELOPE_DECORATION", async () => {
    const { map } = await newOwner();
    const b = await Actor.fresh();
    await b.session();
    const uid = userIdOfSession((await b.cookie())!)!;
    const cases: [string, () => Promise<any>, string][] = [
      ["본문 1001자", () => b.createLetter({ milemapId: map.milemapId, content: "가".repeat(1001) }), "INVALID_REQUEST"],
      ["디자인 31자", () => b.createLetter({ milemapId: map.milemapId, envelopeDesign: "A".repeat(31) }), "INVALID_REQUEST"],
      ["배열 꾸미기", () => b.createLetter({ milemapId: map.milemapId, envelopeDecoration: [{ key: "star" }] }), "INVALID_ENVELOPE_DECORATION"],
      ["잘린 JSON", () => b.call("POST", "/api/letters", `{"milemapId":"${map.milemapId}"`, { "Content-Type": "application/json" }), "INVALID_REQUEST"],
    ];
    for (const [name, run, code] of cases) {
      const r = await run();
      expect(r.status, name).toBe(400);
      expect(r.body.code, name).toBe(code);
      expect(letterCountOfUser(uid), `${name} 뒤 초안이 생김`).toBe(0);
    }
  });
});

test.describe("본문·자동저장 (API)", () => {
  test("[TC-101] 본문 1,000자 저장, 1,001자 PATCH 400 CONTENT_TOO_LONG", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId);
    expect((await b.patch(letterId, { content: "가".repeat(1000) })).status).toBe(204);
    const r = await b.patch(letterId, { content: "가".repeat(1001) });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("CONTENT_TOO_LONG");
    expect((await b.getLetter(letterId)).body.content).toBe("가".repeat(1000));
  });

  test("[TC-102] 줄바꿈·이모지 저장 후 재조회·봉인까지 보존 (개봉은 clock)", async () => {
    const { map } = await newOwner();
    const text = "첫 줄 😀\n둘째 줄";
    const { b, letterId } = await newLetter(map.milemapId, { content: text, region: REGION.해운대구 });
    expect((await b.getLetter(letterId)).body.content).toBe(text);
    expect((await b.seal(letterId)).status).toBe(200);
    expect((await b.getLetter(letterId)).body.content).toBe(text);
  });

  test("[TC-110] 본문만 비우면 지역·봉투는 그대로, 빈 본문은 봉인 불가", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId, { content: "기존 본문", region: REGION.해운대구, design: "ENVELOPE" });
    expect((await b.patch(letterId, { content: "" })).status).toBe(204);
    const g = await b.getLetter(letterId);
    expect(g.body.content ?? "").toBe("");
    expect(g.body.departureSigunguCode).toBe(REGION.해운대구);
    expect(g.body.envelopeDesign).toBe("ENVELOPE");
    const s = await b.seal(letterId);
    expect(s.status).toBe(400);
    expect(s.body.code).toBe("MISSING_FIELDS");
  });

  test("[TC-111] 유효 본문+없는 지역 한 PATCH → 400 INVALID_REGION, 둘 다 기존 값", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId, { content: "기존 본문", region: REGION.해운대구 });
    const r = await b.patch(letterId, { content: "저장되면 안 됨", sigunguCode: "99999" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_REGION");
    const g = await b.getLetter(letterId);
    expect(g.body.content).toBe("기존 본문");
    expect(g.body.departureSigunguCode).toBe(REGION.해운대구);
  });
});
