import { expect, test } from "@playwright/test";
import { Actor, MISSING_UUID, newOwner, tokenOf } from "../support/api";
import { REGION } from "../support/env";
import { mapCountOfUser, userIdOf } from "../support/a-helpers";

async function freshWithSession() {
  const b = await Actor.fresh();
  await b.session();
  return b;
}

test.describe("마일맵 만들기 (API)", () => {
  test("[TC-015] 이름 1자 · 20자는 정상 생성되고 이름이 그대로 저장된다", async () => {
    for (const name of ["가", "가".repeat(20)]) {
      const b = await freshWithSession();
      const r = await b.createMap(name, REGION.마포구);
      expect(r.status, `${name.length}자 생성`).toBe(201);
      expect(r.body.name).toBe(name);
      expect((await b.getMap(r.body.milemapId)).body.name).toBe(name);
    }
  });

  test("[TC-016] 이름 21자는 400 INVALID_REQUEST, 지도 없음", async () => {
    const b = await freshWithSession();
    const r = await b.createMap("가".repeat(21));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_REQUEST");
    expect((await b.me()).body.milemapId).toBeNull();
  });

  test("[TC-017] 빈 이름 · 공백만 이름은 400, 지도 없음", async () => {
    for (const name of ["", "   "]) {
      const b = await freshWithSession();
      const r = await b.createMap(name);
      expect(r.status, JSON.stringify(name)).toBe(400);
      expect(r.body.code).toBe("INVALID_REQUEST");
      expect((await b.me()).body.milemapId).toBeNull();
    }
  });

  test("[TC-018] 이모지 10개(20단위)는 201, 11개(22단위)는 400", async () => {
    const b1 = await freshWithSession();
    const ok = await b1.createMap("😀".repeat(10));
    expect(ok.status, "😀×10 = UTF-16 20단위는 허용").toBe(201);
    expect(ok.body.name).toBe("😀".repeat(10));
    const b2 = await freshWithSession();
    const no = await b2.createMap("😀".repeat(11));
    expect(no.status, "😀×11 = 22단위는 거절").toBe(400);
    expect(no.body.code).toBe("INVALID_REQUEST");
  });

  test("[TC-019] 이름에 탭 · 줄바꿈이 있으면 400 INVALID_REQUEST, 지도 없음", async () => {
    for (const name of ["민\t지", "민\n지"]) {
      const b = await freshWithSession();
      const r = await b.createMap(name);
      expect(r.status, `제어문자 ${JSON.stringify(name)}`).toBe(400);
      expect(r.body.code).toBe("INVALID_REQUEST");
      expect((await b.me()).body.milemapId).toBeNull();
    }
  });

  test("[TC-023] 같은 사용자의 두 번째 생성 · 동시 생성은 409, 사용자당 1개", async () => {
    const { a, map } = await newOwner();
    const again = await a.createMap("민지", REGION.마포구);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("MAILBOX_ALREADY_EXISTS");
    expect((await a.me()).body.milemapId).toBe(map.milemapId);
    expect(mapCountOfUser(userIdOf(await a.cookie()))).toBe(1);

    const b = await freshWithSession();
    const both = await Promise.all([b.createMap("민지"), b.createMap("민지")]);
    const statuses = both.map((r) => r.status).sort();
    expect(statuses, "동시 두 건 → 201 하나 + 409 하나").toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe("MAILBOX_ALREADY_EXISTS");
    expect(mapCountOfUser(userIdOf(await b.cookie()))).toBe(1);
  });

  test("[TC-027] 빈 지역 코드 · 99999 는 400 INVALID_LOCATION, 저장 안 됨", async () => {
    for (const code of ["", "99999"]) {
      const b = await freshWithSession();
      const r = await b.createMap("민지", code);
      expect(r.status, `코드 ${JSON.stringify(code)}`).toBe(400);
      expect(r.body.code).toBe("INVALID_LOCATION");
      expect((await b.me()).body.milemapId).toBeNull();
    }
  });

  test("[TC-028] 세션 없이 생성(정상 · 빈 이름) 은 둘 다 401 NO_SESSION", async () => {
    const c = await Actor.fresh();
    for (const name of ["민지", ""]) {
      const r = await c.createMap(name);
      expect(r.status, `이름 ${JSON.stringify(name)}`).toBe(401);
      expect(r.body.code).toBe("NO_SESSION");
    }
    expect(await c.cookie()).toBeUndefined();
  });
});

test.describe("관리 링크 (API)", () => {
  test("[TC-041,TC-042] 쿠키 없는 클라이언트가 관리 토큰으로 복구하면 같은 사용자 · 같은 지도", async () => {
    const { a, map, token } = await newOwner();
    const c = await Actor.fresh();
    const r = await c.recover(token);
    expect(r.status).toBe(200);
    expect(r.body.milemapId).toBe(map.milemapId);
    expect(r.headers["cache-control"]).toContain("no-store");
    expect(userIdOf(await c.cookie())).toBe(userIdOf(await a.cookie()));
    expect((await c.me()).body.milemapId).toBe(map.milemapId);
    expect((await c.getMap(map.milemapId)).body.isOwner).toBe(true);
  });

  test("[TC-050] 교체하면 옛 토큰은 404 INVALID_MANAGE_TOKEN, 새 토큰은 같은 지도", async () => {
    const { a, map, token } = await newOwner();
    const renew = await a.renewLink(map.milemapId);
    expect(renew.status).toBe(201);
    const fresh = tokenOf(renew.body.manageUrl);
    expect(fresh).not.toBe(token);
    const old = await (await Actor.fresh()).recover(token);
    expect(old.status).toBe(404);
    expect(old.body.code).toBe("INVALID_MANAGE_TOKEN");
    const ok = await (await Actor.fresh()).recover(fresh);
    expect(ok.status).toBe(200);
    expect(ok.body.milemapId).toBe(map.milemapId);
  });

  test("[TC-051] 교체한 세션(A-1)은 유지, 다른 주인 세션(A-2)은 401", async () => {
    const { a: a1, map, token } = await newOwner();
    const a2 = await Actor.fresh();
    expect((await a2.recover(token)).status).toBe(200);
    expect((await a2.me()).body.milemapId).toBe(map.milemapId);
    expect((await a1.renewLink(map.milemapId)).status).toBe(201);
    const m1 = await a1.me();
    expect(m1.status).toBe(200);
    expect(m1.body.milemapId).toBe(map.milemapId);
    const m2 = await a2.me();
    expect(m2.status, "A-2 세션은 끊겨야 함").toBe(401);
    expect(m2.body.code).toBe("NO_SESSION");
    expect((await a2.getMap(map.milemapId)).body.isOwner).toBe(false);
  });

  test("[TC-053] 친구 B 는 403 NOT_MAILBOX_OWNER, 익명은 401 NO_SESSION, A 링크는 유효", async () => {
    const { map, token } = await newOwner();
    const b = await freshWithSession();
    const rb = await b.renewLink(map.milemapId);
    expect(rb.status).toBe(403);
    expect(rb.body.code).toBe("NOT_MAILBOX_OWNER");
    const anon = await Actor.fresh();
    const ra = await anon.renewLink(map.milemapId);
    expect(ra.status).toBe(401);
    expect(ra.body.code).toBe("NO_SESSION");
    expect((await (await Actor.fresh()).recover(token)).status).toBe(200);
  });

  test("[TC-054] 없는 지도 · 형식 다른 ID 의 링크 교체는 404 MAILBOX_NOT_FOUND", async () => {
    const { a } = await newOwner();
    for (const id of [MISSING_UUID, "qa-missing"]) {
      const r = await a.renewLink(id);
      expect(r.status, id).toBe(404);
      expect(r.body.code).toBe("MAILBOX_NOT_FOUND");
    }
  });

  test("[TC-058] 토큰 원문은 생성 · 교체 응답에만 있고 일반 조회에는 없다", async () => {
    const { a, map, token } = await newOwner();
    expect(map.manageUrl).toContain(`/m/${token}`);
    const getOwner = await a.getMap(map.milemapId);
    const me = await a.me();
    const getAnon = await (await Actor.fresh()).getMap(map.milemapId);
    for (const [label, r] of [["주인 지도 조회", getOwner], ["me", me], ["친구 지도 조회", getAnon]] as const) {
      expect(r.text, `${label} 응답에 토큰 원문`).not.toContain(token);
      expect(r.text, `${label} 응답에 /m/ 링크`).not.toContain("/m/");
    }
    const renew = await a.renewLink(map.milemapId);
    const fresh = tokenOf(renew.body.manageUrl);
    expect(renew.headers["cache-control"]).toContain("no-store");
    const after = await a.getMap(map.milemapId);
    expect(after.text).not.toContain(fresh);
    expect(after.text).not.toContain(token);
  });

  test("[TC-059] 형식은 맞지만 없는 43자 토큰은 404 INVALID_MANAGE_TOKEN", async () => {
    const r = await (await Actor.fresh()).recover("Qa_" + "x".repeat(37) + "-9Z");
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("INVALID_MANAGE_TOKEN");
    expect(r.headers["set-cookie"]).toBeUndefined();
  });

  test("[TC-047] 공유 링크 ID 를 토큰으로 보내도 주인 세션이 나오지 않는다", async () => {
    const { map } = await newOwner();
    const c = await Actor.fresh();
    const r = await c.recover(map.milemapId);
    expect(r.status).toBe(404);
    expect(await c.cookie()).toBeUndefined();
  });
});
