import { z } from "zod";
import { route } from "@/server/http";
import { computeReadiness } from "@/server/services/readiness";

export const GET = route<{ id: string }>("user", async ({ db, params }) => computeReadiness(db, z.uuid().parse(params.id)));
