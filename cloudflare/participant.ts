import { verifyStudyGrant } from "./study-token.js";
import type { Env } from "./worker.js";

type ParticipantEnv = Pick<Env, "ASSETS" | "REVIEWER_STUDIES" | "REVIEWER_STUDY_SECRET">;

const SECURITY = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

// The public Worker has no owner, investigation, quota or AI routes.
export default {
  async fetch(request: Request, env: ParticipantEnv): Promise<Response> {
    return await participantRoute(request, env) ?? jsonError("Not found", 404);
  },
};

export async function participantRoute(request: Request, env: ParticipantEnv): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (url.pathname === "/api/reviewer-influence-pilot") return participantStudy(request, env, url);
  const asset = url.pathname === "/study/reviewer-influence" ? "/reviewer-influence"
    : ["/style.css", "/reviewer-influence.css", "/reviewer-influence.js"].includes(url.pathname)
      ? url.pathname : undefined;
  if (!asset) return undefined;
  if (!["GET", "HEAD"].includes(request.method)) return jsonError("Method not allowed", 405);
  return secure(await env.ASSETS.fetch(new URL(asset, url), { method: request.method }));
}

async function participantStudy(request: Request, env: ParticipantEnv, url: URL): Promise<Response> {
  if (!env.REVIEWER_STUDY_SECRET) return jsonError("Study is unavailable", 503);
  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return jsonError("Study link required", 403);
  let grant;
  try {
    grant = await verifyStudyGrant(authorization.slice(7), env.REVIEWER_STUDY_SECRET);
  } catch {
    return jsonError("Study link invalid or expired", 403);
  }
  if (request.method === "POST" && request.headers.get("Origin") !== url.origin) {
    return jsonError("Same-origin requests required", 403);
  }
  if (!["GET", "POST"].includes(request.method)) return jsonError("Method not allowed", 405);
  const stub = env.REVIEWER_STUDIES.get(env.REVIEWER_STUDIES.idFromName(grant.participantId));
  const headers = new Headers({ "X-Study-Participant": grant.participantId, "X-Study-Expires": String(grant.expiresAt) });
  const init: RequestInit = { method: request.method, headers };
  if (request.method === "POST") init.body = request.body;
  return secure(await stub.fetch("http://study/", init));
}

export function secure(response: Response) {
  const copy = new Response(response.body, response);
  for (const [key, value] of Object.entries(SECURITY)) copy.headers.set(key, value);
  return copy;
}
export function jsonError(error: string, status: number) { return Response.json({ error }, { status, headers: SECURITY }); }
