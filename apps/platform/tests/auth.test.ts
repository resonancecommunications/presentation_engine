import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { GET as me } from "@/app/api/auth/me/route";
import { GET as listUsers, POST as createUser } from "@/app/api/users/route";
import { PATCH as patchUser } from "@/app/api/users/[id]/route";
import { call, createUserAndLogin, setupTestDb } from "./helpers";

let db: Db;
beforeEach(async () => {
  db = await setupTestDb();
});

describe("password hashing", () => {
  it("verifies correct and rejects wrong passwords", async () => {
    const h = await hashPassword("s3cret-password");
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("s3cret-password", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe("authentication", () => {
  it("logs in, reads the session and logs out", async () => {
    const { cookie, user } = await createUserAndLogin(db, "coordinator", "Coord@Test.local");
    expect(cookie).toMatch(/^res_session=/);

    const who = await call(me, { cookie });
    expect(who.status).toBe(200);
    expect(who.data.user).toMatchObject({ id: user.id, email: "coord@test.local", role: "coordinator" });

    const out = await call(logout, { method: "POST", cookie });
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call(me, { cookie })).status).toBe(401);
  });

  it("rejects bad credentials without revealing which part was wrong", async () => {
    await createUserAndLogin(db, "coordinator", "a@test.local");
    const wrongPw = await call(login, { body: { email: "a@test.local", password: "nope" } });
    const noUser = await call(login, { body: { email: "missing@test.local", password: "nope" } });
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.data.error.message).toBe(noUser.data.error.message);
  });

  it("sets the Secure cookie flag only for HTTPS requests", async () => {
    const { password, user } = await createUserAndLogin(db, "coordinator", "s@test.local");
    const plain = await call(login, { body: { email: user.email, password } });
    expect(plain.headers.get("set-cookie")).not.toContain("Secure");
    const https = await call(login, {
      body: { email: user.email, password },
      headers: { "x-forwarded-proto": "https" },
    });
    expect(https.headers.get("set-cookie")).toContain("; Secure");
  });

  it("requires authentication for protected endpoints", async () => {
    expect((await call(me)).status).toBe(401);
    expect((await call(me, { cookie: "res_session=forged" })).status).toBe(401);
  });

  it("rate limits repeated login failures", async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await call(login, { body: { email: "x@test.local", password: "bad" } })).status;
    }
    expect(last).toBe(429);
  });

  it("rejects cross-origin state-changing requests", async () => {
    const res = await call(login, {
      body: { email: "a@test.local", password: "x" },
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });

  it("validates login input", async () => {
    const res = await call(login, { body: { email: "not-an-email", password: "x" } });
    expect(res.status).toBe(400);
    expect(res.data.error.code).toBe("validation_error");
  });
});

describe("password change", () => {
  it("requires the current password and signs out other sessions", async () => {
    const { POST: changePw } = await import("@/app/api/auth/password/route");
    const a = await createUserAndLogin(db, "coordinator", "pw@test.local");
    const other = await call(login, { body: { email: "pw@test.local", password: a.password } });
    const otherCookie = other.headers.get("set-cookie")!.split(";")[0]!;

    const wrong = await call(changePw, { body: { currentPassword: "nope", newPassword: "brand-new-password" }, cookie: a.cookie });
    expect(wrong.status).toBe(400);
    const short = await call(changePw, { body: { currentPassword: a.password, newPassword: "short" }, cookie: a.cookie });
    expect(short.status).toBe(400);

    const ok = await call(changePw, { body: { currentPassword: a.password, newPassword: "brand-new-password" }, cookie: a.cookie });
    expect(ok.status).toBe(200);
    const fresh = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect((await call(me, { cookie: fresh })).status).toBe(200);
    expect((await call(me, { cookie: otherCookie })).status).toBe(401);
    expect((await call(login, { body: { email: "pw@test.local", password: a.password } })).status).toBe(401);
    expect((await call(login, { body: { email: "pw@test.local", password: "brand-new-password" } })).status).toBe(200);
  });
});

describe("user management", () => {
  it("allows admins to create users and blocks coordinators", async () => {
    const admin = await createUserAndLogin(db, "admin");
    const coord = await createUserAndLogin(db, "coordinator");
    const newUser = { email: "new@test.local", name: "New Person", password: "long-enough-pw" };

    expect((await call(createUser, { body: newUser, cookie: coord.cookie })).status).toBe(403);
    const created = await call(createUser, { body: newUser, cookie: admin.cookie });
    expect(created.status).toBe(201);
    expect(created.data.user).not.toHaveProperty("passwordHash");
    expect((await call(createUser, { body: newUser, cookie: admin.cookie })).status).toBe(409);

    const list = await call(listUsers, { cookie: coord.cookie });
    expect(list.data.users).toHaveLength(3);
  });

  it("deactivating a user ends their sessions and blocks login", async () => {
    const admin = await createUserAndLogin(db, "admin");
    const coord = await createUserAndLogin(db, "coordinator", "c@test.local");
    const res = await call(patchUser, {
      method: "PATCH",
      body: { isActive: false },
      params: { id: coord.user.id },
      cookie: admin.cookie,
    });
    expect(res.status).toBe(200);
    expect((await call(me, { cookie: coord.cookie })).status).toBe(401);
    expect((await call(login, { body: { email: "c@test.local", password: coord.password } })).status).toBe(401);

    const self = await call(patchUser, {
      method: "PATCH",
      body: { isActive: false },
      params: { id: admin.user.id },
      cookie: admin.cookie,
    });
    expect(self.status).toBe(422);
  });
});
