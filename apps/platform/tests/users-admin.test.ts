import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { GET as listUsers } from "@/app/api/users/route";
import { DELETE as deleteUser, PATCH as patchUser } from "@/app/api/users/[id]/route";
import { DELETE as deletePhoto, GET as getPhoto, PUT as putPhoto } from "@/app/api/users/[id]/photo/route";
import { GET as me } from "@/app/api/auth/me/route";
import { PUT as setPassword } from "@/app/api/users/[id]/password/route";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as workspace } from "@/app/api/events/[id]/route";
import { call, createUserAndLogin, SAMPLES, setupTestDb } from "./helpers";

let db: Db;
let admin: { user: { id: string }; cookie: string };
let coord: { user: { id: string }; cookie: string };

beforeEach(async () => {
  db = await setupTestDb();
  admin = await createUserAndLogin(db, "admin");
  coord = await createUserAndLogin(db, "coordinator");
});

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);

describe("users (administrators)", () => {
  it("edit a user's name, email and role; a demoted user is signed out", async () => {
    const res = await call(patchUser, { method: "PATCH", params: { id: coord.user.id }, body: { name: "Cora Ord", role: "admin" }, cookie: admin.cookie });
    expect(res.data.user).toMatchObject({ name: "Cora Ord", role: "admin" });
    expect((await call(me, { cookie: coord.cookie })).status).toBe(401);
    // Email (anyone's, own included), own role, coordinators: refused.
    const other = await createUserAndLogin(db, "coordinator", "taken@test.local");
    expect((await call(patchUser, { method: "PATCH", params: { id: other.user.id }, body: { email: "new@example.com" }, cookie: admin.cookie })).status).toBe(400);
    expect((await call(patchUser, { method: "PATCH", params: { id: admin.user.id }, body: { email: "new@example.com" }, cookie: admin.cookie })).status).toBe(400);
    expect((await call(patchUser, { method: "PATCH", params: { id: admin.user.id }, body: { role: "coordinator" }, cookie: admin.cookie })).status).toBe(422);
    expect((await call(patchUser, { method: "PATCH", params: { id: other.user.id }, body: { name: "x" }, cookie: other.cookie })).status).toBe(403);
  });

  it("delete a user: their history stays, events lose the coordinator; not yourself, not the last admin", async () => {
    const eventId = (await call(createEvent, { body: { title: "Gala", startsAt: "2026-12-01T09:00:00Z", endsAt: "2026-12-01T17:00:00Z", coordinatorId: coord.user.id }, cookie: coord.cookie })).data.event.id;
    expect((await call(deleteUser, { method: "DELETE", params: { id: coord.user.id }, cookie: admin.cookie })).status).toBe(200);
    const users = (await call(listUsers, { cookie: admin.cookie })).data.users as { id: string }[];
    expect(users.map((u) => u.id)).not.toContain(coord.user.id);
    expect((await call(workspace, { params: { id: eventId }, cookie: admin.cookie })).data.event.coordinatorId).toBeNull();

    expect((await call(deleteUser, { method: "DELETE", params: { id: admin.user.id }, cookie: admin.cookie })).status).toBe(422);
    const second = await createUserAndLogin(db, "admin");
    // The other admin can't remove the last *active* one either.
    await call(patchUser, { method: "PATCH", params: { id: second.user.id }, body: { isActive: false }, cookie: admin.cookie });
    const third = await createUserAndLogin(db, "admin");
    await call(patchUser, { method: "PATCH", params: { id: third.user.id }, body: { isActive: false }, cookie: admin.cookie });
    expect((await call(patchUser, { method: "PATCH", params: { id: admin.user.id }, body: { isActive: false }, cookie: admin.cookie })).status).toBe(422);
  });

  it("set a user's password: they are signed out and sign in with the new one; admins only", async () => {
    const email = (await call(me, { cookie: coord.cookie })).data.user.email as string;
    expect((await call(setPassword, { method: "PUT", params: { id: coord.user.id }, body: { password: "short" }, cookie: admin.cookie })).status).toBe(400);
    expect((await call(setPassword, { method: "PUT", params: { id: admin.user.id }, body: { password: "a-new-password-1" }, cookie: coord.cookie })).status).toBe(403);
    expect((await call(setPassword, { method: "PUT", params: { id: coord.user.id }, body: { password: "a-new-password-1" }, cookie: admin.cookie })).status).toBe(200);
    expect((await call(me, { cookie: coord.cookie })).status).toBe(401);
    expect((await call(login, { body: { email, password: "correct-horse-battery" } })).status).toBe(401);
    expect((await call(login, { body: { email, password: "a-new-password-1" } })).status).toBe(200);
    // Your own: you stay signed in.
    expect((await call(setPassword, { method: "PUT", params: { id: admin.user.id }, body: { password: "admin-new-pass-1" }, cookie: admin.cookie })).status).toBe(200);
    expect((await call(me, { cookie: admin.cookie })).status).toBe(200);
  });

  it("set, serve and remove a user's photo (images only)", async () => {
    const put = await call(putPhoto, { method: "PUT", params: { id: coord.user.id }, raw: jpeg(), headers: { "content-type": "image/jpeg" }, cookie: admin.cookie });
    expect(put.status).toBe(200);
    const url = put.data.user.photoUrl as string;
    expect(url).toMatch(new RegExp(`^/api/users/${coord.user.id}/photo\\?v=\\d+$`));
    const got = await call(getPhoto, { params: { id: coord.user.id }, cookie: coord.cookie, raw: undefined });
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect((await call(me, { cookie: coord.cookie })).data.user.photoUrl).toBe(url);
    expect((await call(putPhoto, { method: "PUT", params: { id: coord.user.id }, raw: SAMPLES.pdf(), cookie: admin.cookie })).status).toBe(415);
    expect((await call(putPhoto, { method: "PUT", params: { id: coord.user.id }, raw: jpeg(), cookie: coord.cookie })).status).toBe(403);
    expect((await call(deletePhoto, { method: "DELETE", params: { id: coord.user.id }, cookie: admin.cookie })).data.user.photoUrl).toBeNull();
    expect((await call(getPhoto, { params: { id: coord.user.id }, cookie: coord.cookie })).status).toBe(404);
  });
});
