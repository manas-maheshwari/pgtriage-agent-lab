import type { AiBinding } from "./model.js";
import type { Investigation } from "./investigation.js";
import { verifiedOwner, investigationName, type AccessConfig } from "./access.js";
import { SHARED_QUOTA, liveWindowOpen, type InferenceQuota } from "./quota.js";
import { participantRoute, jsonError, secure } from "./participant.js";
import type { ReviewerInfluencePilot } from "./reviewer-influence-pilot.js";
export { Investigation } from "./investigation.js";
export { InferenceQuota } from "./quota.js";
export { ReviewerInfluencePilot } from "./reviewer-influence-pilot.js";

export interface Env extends AccessConfig {
  INVESTIGATIONS: DurableObjectNamespace<Investigation>;
  ASSETS: Fetcher;
  MODEL_MODE: string;
  LOCAL_ONLY: string;
  AI?: AiBinding;
  QUOTA?: DurableObjectNamespace<InferenceQuota>;
  REVIEWER_STUDIES: DurableObjectNamespace<ReviewerInfluencePilot>;
  REVIEWER_STUDY_SECRET?: string;
  INFERENCE_ENABLED?: string;
  LIVE_UNTIL?: string;
  ADVICE_REVIEW_RESUME?: string;
}

const COOKIE = "pgtriage_session";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (env.LOCAL_ONLY === "true" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      return jsonError("Local review build", 403);
    }
    const participant = await participantRoute(request, env);
    if (participant) return participant;
    let owner = "local-review";
    if (env.LOCAL_ONLY === "false") {
      try { owner = await verifiedOwner(request, env); }
      catch { return jsonError("Access denied", 403); }
    } else if (env.LOCAL_ONLY !== "true") {
      return jsonError("Access denied", 403);
    }
    if (!url.pathname.startsWith("/api/")) {
      const asset = await env.ASSETS.fetch(request);
      return secure(asset);
    }
    if (url.pathname === "/api/reviewer-influence-pilot/admin") {
      if (request.method !== "GET") return jsonError("Method not allowed", 405);
      const participantId = url.searchParams.get("participant") ?? "";
      if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(participantId)) return jsonError("Invalid participant", 400);
      const stub = env.REVIEWER_STUDIES.get(env.REVIEWER_STUDIES.idFromName(participantId));
      return secure(await stub.fetch("http://study/admin", { headers: {
        "X-Study-Participant": participantId,
        "X-Study-Admin": "true",
      } }));
    }
    if (url.pathname === "/api/inference" && env.LOCAL_ONLY === "false" && env.QUOTA) {
      const quota = env.QUOTA.get(env.QUOTA.idFromName(SHARED_QUOTA));
      if (request.method === "GET") return secure(Response.json(await quota.status()));
      if (request.method === "DELETE" && request.headers.get("Origin") === url.origin) return secure(Response.json(await quota.disable()));
      return jsonError("Method not allowed", 405);
    }
    if (!["/api/investigation", "/api/session"].includes(url.pathname)) return jsonError("Not found", 404);
    const isReset = url.pathname === "/api/session";
    if ((isReset && request.method !== "POST") || (!isReset && !["GET", "POST"].includes(request.method))) return jsonError("Method not allowed", 405);
    if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return jsonError("Same-origin requests required", 403);
    if (!isReset && request.method === "POST" && env.LOCAL_ONLY === "false" && !liveWindowOpen(env)) return jsonError("Live inference is disabled. Saved investigations remain available.", 503);
    let sessionId = request.headers.get("Cookie")?.split(";").map((v) => v.trim()).find((v) => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const fresh = isReset || !sessionId || !/^[a-f0-9]{64}$/.test(sessionId);
    if (fresh) sessionId = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
    const stub = env.INVESTIGATIONS.get(env.INVESTIGATIONS.idFromName(investigationName(owner, sessionId!)));
    let response: Response;
    if (request.method === "GET" || isReset) {
      response = await stub.fetch("http://investigation/", { headers: { "X-Investigation-Owner": owner } });
    } else {
      if (!request.headers.get("Content-Type")?.startsWith("application/json")) return jsonError("JSON required", 415);
      const reader = request.body?.getReader();
      if (!reader) return jsonError("Question required", 400);
      let size = 0;
      const parts: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 8192) { await reader.cancel(); return jsonError("Question too large", 413); }
        parts.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
      response = await stub.fetch("http://investigation/", { method: "POST", body: bytes, headers: { "Content-Type": "application/json", "X-Investigation-Owner": owner } });
    }
    const result = secure(response);
    if (fresh) result.headers.set("Set-Cookie", `${COOKIE}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${url.protocol === "https:" ? "; Secure" : ""}`);
    return result;
  },
} satisfies ExportedHandler<Env>;
