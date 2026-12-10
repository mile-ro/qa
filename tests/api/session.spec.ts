import { expect, test } from "@playwright/test";
import { Actor, newOwner } from "../support/api";
import { expireSessionByToken, userIdOfSession } from "../support/infra";

test.describe("랜딩·세션 (API)", () => {
  test("[TC-010] 유효 쿠키의 세션 재요청은 200이고 새 사용자가 생기지 않는다", async () => {
    const b = await Actor.fresh();
    expect((await b.session()).status).toBe(201);
    const before = userIdOfSession((await b.cookie())!);
    const again = await b.session();
    expect(again.status).toBe(200);
    expect(again.headers["set-cookie"]).toBeUndefined();
    expect(userIdOfSession((await b.cookie())!)).toBe(before);
  });

  test("[TC-011] 만료 세션은 me 401 NO_SESSION, 다시 발급하면 정상", async () => {
    const b = await Actor.fresh();
    await b.session();
    expect(expireSessionByToken((await b.cookie())!)).toHaveLength(1);
    const me = await b.me();
    expect(me.status).toBe(401);
    expect(me.body.code).toBe("NO_SESSION");
    expect((await b.session()).status).toBe(201);
    expect((await b.me()).status).toBe(200);
  });

  test("[TC-012] me 는 주인에게만 자기 마일맵 ID와 hasMailbox=true, no-store", async () => {
    const { a, map } = await newOwner();
    const b = await Actor.fresh();
    await b.session();
    const ma = await a.me();
    const mb = await b.me();
    expect(ma.status).toBe(200);
    expect(ma.body).toMatchObject({ milemapId: map.milemapId, hasMailbox: true });
    expect(mb.body).toMatchObject({ milemapId: null, hasMailbox: false });
    expect(ma.headers["cache-control"]).toContain("no-store");
    expect(mb.headers["cache-control"]).toContain("no-store");
  });
});
