import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import { reset } from "cloudflare:test";
import participant from "../participant.js";
import type { Env } from "../worker.js";
import { signStudyGrant } from "../study-token.js";

afterEach(async () => reset());

it("serves only participant assets and requires a signed invitation even without Access", async () => {
  const bindings = env as unknown as Env;
  const read = (path: string, token = "") => participant.fetch(new Request("https://pilot.example" + path,
    { headers: { Authorization: "Bearer " + token } }), bindings);
  for (const path of ["/study/reviewer-influence", "/style.css", "/reviewer-influence.js", "/reviewer-influence.css"]) {
    expect((await read(path)).status).toBe(200);
  }
  const api = "/api/reviewer-influence-pilot";
  expect((await read(api)).status).toBe(403);
  const token = await signStudyGrant({ participantId: "pilot-public-test", mode: "pilot",
    version: 1, expiresAt: Date.now() + 60000 }, bindings.REVIEWER_STUDY_SECRET!);
  expect((await read(api, token)).status).toBe(200);
  for (const path of ["/", "/app.js", api + "/admin", "/api/inference", "/api/investigation", "/api/session"]) {
    expect((await read(path, token)).status).toBe(404);
  }
});
