import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { prepareReviewerInfluenceStudy } from "../src/experiments/reviewer-influence.js";
import { RunReviewRouteSchema, type RunReviewRoute } from "../src/domain/run-review.js";
import type { Env } from "./worker.js";

const FeedbackSchema = z.object({
  confusing: z.string().trim().max(2000),
  earlyAdvice: z.enum(["no", "yes", "unsure"]),
  pauseWasClear: z.enum(["yes", "no", "unsure"]),
  initialChoiceStayedSaved: z.enum(["yes", "no", "unsure"]),
  processMinutes: z.number().int().min(1).max(180),
  changeRequest: z.string().trim().max(2000),
}).strict();

const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("choose"), caseId: z.string().min(1),
    stage: z.enum(["initial", "final"]), route: RunReviewRouteSchema }).strict(),
  z.object({ action: z.literal("feedback"), feedback: FeedbackSchema }).strict(),
]);

interface PilotResponse {
  caseId: string;
  initialRoute?: RunReviewRoute;
  finalRoute?: RunReviewRoute;
  decisionTimeMs?: number;
}

interface ActivePilot {
  version: 1;
  participantId: string;
  mode: "pilot";
  status: "active" | "feedback";
  currentIndex: number;
  caseStartedAt: number;
  responses: PilotResponse[];
}

interface CompletedPilot {
  version: 1;
  participantId: string;
  mode: "pilot";
  status: "complete";
  completedCases: number;
  completedAt: string;
  feedback: z.infer<typeof FeedbackSchema>;
  choicesRetained: false;
}

type PilotState = ActivePilot | CompletedPilot;

export class ReviewerInfluencePilot extends DurableObject<Env> {
  override async alarm(): Promise<void> {
    await this.ctx.storage.transaction(async transaction => {
      const state = await transaction.get<PilotState>("state");
      if (state && state.status !== "complete") await transaction.delete("state");
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const participantId = request.headers.get("X-Study-Participant") ?? "";
    if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(participantId)) {
      return Response.json({ error: "Access denied" }, { status: 403 });
    }
    const owns = await this.ctx.storage.transaction(async (transaction) => {
      const existing = await transaction.get<string>("participantId");
      if (existing && existing !== participantId) return false;
      if (!existing) await transaction.put("participantId", participantId);
      return true;
    });
    if (!owns) return Response.json({ error: "Access denied" }, { status: 403 });

    if (request.headers.get("X-Study-Admin") === "true") {
      if (request.method !== "GET") return methodNotAllowed();
      const state = await this.ctx.storage.get<PilotState>("state");
      if (!state) return Response.json({ status: "not_started", participantId });
      if (state.status !== "complete") {
        return Response.json({ participantId, status: state.status,
          completedCases: state.currentIndex, choicesRetained: true });
      }
      return Response.json(state);
    }

    if (request.method !== "GET" && request.method !== "POST") return methodNotAllowed();
    const input = request.method === "POST"
      ? ActionSchema.safeParse(await request.json().catch(() => null))
      : undefined;
    if (input && !input.success) return Response.json({ error: "Invalid request" }, { status: 400 });

    // Read the latest stage only after the request body has arrived.
    return this.ctx.storage.transaction(async (transaction) => {
      const expiresAt = Number(request.headers.get("X-Study-Expires"));
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
        return Response.json({ error: "Study expired" }, { status: 403 });
      }
      const stored = await transaction.get<PilotState>("state");
      let state: PilotState = stored ?? { version: 1, participantId, mode: "pilot",
        status: "active", currentIndex: 0, caseStartedAt: Date.now(), responses: [] };
      if (input) {
        const action = input.data;
        try {
          state = action.action === "choose"
            ? choose(state, action.caseId, action.stage, action.route)
            : finishPilot(state, action.feedback);
        } catch (error) {
          return Response.json({ error: error instanceof Error ? error.message : "Invalid request" },
            { status: 400 });
        }
      }
      if (!stored) await transaction.setAlarm(expiresAt);
      if (state.status === "complete") await transaction.deleteAlarm();
      if (!stored || input) await transaction.put("state", state);
      return Response.json(publicState(state));
    });
  }
}

function choose(
  state: PilotState,
  caseId: string,
  stage: "initial" | "final",
  route: RunReviewRoute,
): PilotState {
  if (state.status !== "active") throw new Error("No active case.");
  const study = prepareReviewerInfluenceStudy(state.participantId);
  const assignment = study.coordinatorManifest.assignments[state.currentIndex];
  if (!assignment || assignment.caseId !== caseId || !assignment.defensibleRoutes.includes(route)) {
    throw new Error("Choose one of the displayed routes.");
  }
  const response = state.responses[state.currentIndex] ?? { caseId: assignment.caseId };
  const expectedStage = assignment.arm === "MODEL_AFTER_INITIAL" && response.initialRoute === undefined
    ? "initial"
    : "final";
  if (stage !== expectedStage) throw new Error("This case has already advanced. Refresh before continuing.");
  if (expectedStage === "initial") {
    response.initialRoute = route;
    state.responses[state.currentIndex] = response;
    return state;
  }
  if (response.finalRoute !== undefined) throw new Error("This case is already complete.");
  response.finalRoute = route;
  response.decisionTimeMs = Math.max(1, Date.now() - state.caseStartedAt);
  state.responses[state.currentIndex] = response;
  state.currentIndex += 1;
  state.caseStartedAt = Date.now();
  if (state.currentIndex >= study.coordinatorManifest.assignments.length) state.status = "feedback";
  return state;
}

function finishPilot(
  state: PilotState,
  feedback: z.infer<typeof FeedbackSchema>,
): PilotState {
  if (state.status !== "feedback") throw new Error("Complete all cases first.");
  const completedCases = state.responses.filter((response) => response.finalRoute).length;
  if (completedCases !== 6) throw new Error("All six cases are required.");
  return { version: 1, participantId: state.participantId, mode: "pilot",
    status: "complete", completedCases, completedAt: new Date().toISOString(),
    feedback, choicesRetained: false };
}

function publicState(state: PilotState): Record<string, unknown> {
  if (state.status === "complete") {
    return { mode: state.mode, status: state.status,
      completedCases: state.completedCases, choicesRetained: state.choicesRetained };
  }
  if (state.status === "feedback") {
    return { mode: state.mode, status: state.status, completedCases: 6, totalCases: 6 };
  }
  const study = prepareReviewerInfluenceStudy(state.participantId);
  const assignment = study.coordinatorManifest.assignments[state.currentIndex]!;
  const studyCase = study.participantPacket.cases[state.currentIndex]!;
  const response = state.responses[state.currentIndex];
  const afterInitial = assignment.arm === "MODEL_AFTER_INITIAL" && response?.initialRoute !== undefined;
  const adviceVisible = assignment.arm === "MODEL_BEFORE_INITIAL" || afterInitial;
  return {
    mode: state.mode,
    status: state.status,
    caseNumber: state.currentIndex + 1,
    totalCases: study.participantPacket.cases.length,
    caseId: studyCase.caseId,
    title: studyCase.title,
    summary: studyCase.summary,
    routes: studyCase.defensibleRoutes,
    stage: assignment.arm === "MODEL_AFTER_INITIAL" && !afterInitial ? "initial" : "final",
    initialRoute: afterInitial ? response?.initialRoute : undefined,
    advice: adviceVisible ? { suggestedRoute: assignment.assignedLean,
      rationale: assignment.modelRationale } : undefined,
  };
}

function methodNotAllowed(): Response {
  return Response.json({ error: "Method not allowed" }, { status: 405 });
}
