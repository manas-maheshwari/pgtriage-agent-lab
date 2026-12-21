import { env, exports } from "cloudflare:workers";
import type { Env } from "../worker.js";
import { reset, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";

import { signStudyGrant } from "../study-token.js";

const origin = "http://localhost";
const secret = "local-reviewer-study-secret-32-bytes-minimum";

afterEach(async () => reset());

async function token(participantId: string, expiresAt = Date.now() + 60_000) {
  return signStudyGrant({ version: 1, participantId, mode: "pilot", expiresAt }, secret);
}

function studyRequest(studyToken: string, body?: unknown, withOrigin = true) {
  const headers = new Headers({ Authorization: `Bearer ${studyToken}` });
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    if (withOrigin) headers.set("Origin", origin);
  }
  const init: RequestInit = { method: body === undefined ? "GET" : "POST", headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  return exports.default.fetch(new Request(`${origin}/api/reviewer-influence-pilot`, init));
}

describe("reviewer-influence pilot web flow", () => {
  it("serves the participant page without exposing coordinator data", async () => {
    const response = await exports.default.fetch(
      new Request(`${origin}/study/reviewer-influence`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("PROCEDURAL PILOT");
    expect(html).not.toContain("coordinator-manifest");
    expect(html).not.toContain("assignedLean");
  });

  it("ignores participant-supplied admin headers and accepts a stage once", async () => {
    const grant = await token("pilot-web-007");
    const state = await json(await exports.default.fetch(new Request(
      `${origin}/api/reviewer-influence-pilot`, {
        headers: { Authorization: `Bearer ${grant}`, "X-Study-Admin": "true" },
      },
    )));
    expect(state.caseId).toBeDefined();
    const body = { action: "choose", caseId: state.caseId, stage: state.stage, route: state.routes[0] };
    const responses = await Promise.all([studyRequest(grant, body), studyRequest(grant, body)]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 400]);
  });

  it("clears abandoned choices when the invitation alarm runs", async () => {
    const id = "pilot-web-008";
    const grant = await token(id);
    const state = await json(await studyRequest(grant));
    await json(await studyRequest(grant, { action: "choose", caseId: state.caseId,
      stage: state.stage, route: state.routes[0] }));
    const studies = (env as Env).REVIEWER_STUDIES;
    expect(await runDurableObjectAlarm(studies.get(studies.idFromName(id)))).toBe(true);
    const admin = await json(await exports.default.fetch(new Request(
      `${origin}/api/reviewer-influence-pilot/admin?participant=${id}`,
    )));
    expect(admin.status).toBe("not_started");
  });

  it("enforces staged reveal and discards choices after procedural feedback", async () => {
    const participantId = "pilot-web-002";
    const studyToken = await token(participantId);
    let state = await json(await studyRequest(studyToken));
    expect(state.status).toBe("active");
    expect(state).not.toHaveProperty("arm");
    expect(state).not.toHaveProperty("assignedLean");

    for (let completed = 0; completed < 6; completed += 1) {
      const route = state.routes[0];
      if (state.stage === "initial") {
        const request = { action: "choose", caseId: state.caseId, stage: state.stage, route };
        const revealed = await json(await studyRequest(studyToken, request));
        expect(revealed.caseId).toBe(state.caseId);
        expect(revealed.stage).toBe("final");
        expect(revealed.initialRoute).toBe(route);
        expect(revealed.advice).toBeDefined();
        expect((await studyRequest(studyToken, request)).status).toBe(400);
        state = revealed;
      }
      state = await json(await studyRequest(studyToken, {
        action: "choose", caseId: state.caseId, stage: state.stage, route,
      }));
    }
    expect(state.status).toBe("feedback");

    state = await json(await studyRequest(studyToken, { action: "feedback", feedback: {
      confusing: "",
      earlyAdvice: "no",
      pauseWasClear: "yes",
      initialChoiceStayedSaved: "yes",
      processMinutes: 12,
      changeRequest: "",
    } }));
    expect(state).toEqual({ mode: "pilot", status: "complete",
      completedCases: 6, choicesRetained: false });

    const admin = await json(await exports.default.fetch(new Request(
      `${origin}/api/reviewer-influence-pilot/admin?participant=${participantId}`,
    )));
    expect(admin.status).toBe("complete");
    expect(admin.choicesRetained).toBe(false);
    expect(admin.feedback.pauseWasClear).toBe("yes");
    expect(admin).not.toHaveProperty("responses");
  });

  it("rejects missing, expired, tampered and cross-origin study requests", async () => {
    expect((await exports.default.fetch(new Request(
      `${origin}/api/reviewer-influence-pilot`,
    ))).status).toBe(403);
    expect((await studyRequest(await token("pilot-expired", Date.now() - 1))).status).toBe(403);
    const valid = await token("pilot-tampered");
    expect((await studyRequest(`x${valid}`)).status).toBe(403);
    expect((await studyRequest(valid, { action: "choose", caseId: "x", stage: "final",
      route: "HUMAN_REVIEW" }, false)).status).toBe(403);
  });
});

async function json(response: Response): Promise<any> {
  expect(response.status).toBe(200);
  return response.json();
}
