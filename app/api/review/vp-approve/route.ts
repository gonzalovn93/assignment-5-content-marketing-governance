/**
 * POST /api/review/vp-approve  —  VP approves or rejects a content item.
 *
 * Thin Next.js wrapper over `governance/approval-api.ts`. On approval, the
 * governance module triggers the publish step, which is the only path that
 * writes to the `published/` folder of the repo.
 *
 * Auth: shared-secret header `x-vp-secret`. Production would be SSO with
 * a VP role on a separate identity from the reviewer to enforce
 * separation of duties.
 */

import { vpApprove } from "../../../../src/governance/approval-api";

type RouteRequest = Request & { url: string };

export async function POST(req: RouteRequest): Promise<Response> {
  const url = new URL(req.url);
  let body: { run_id?: string; topic?: string; decision?: "approved" | "rejected"; actor?: string } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    // Allow query-string fallback for the alert links.
  }
  const runId = body.run_id ?? url.searchParams.get("run_id") ?? "";
  const topic = body.topic ?? url.searchParams.get("topic") ?? "";
  const decision = (body.decision ?? url.searchParams.get("decision") ?? "approved") as "approved" | "rejected";
  const actor = body.actor ?? "vp";
  const secret = req.headers.get("x-vp-secret") ?? undefined;

  if (!runId || !topic) {
    return Response.json({ ok: false, message: "run_id and topic are required" }, { status: 400 });
  }

  const result = await vpApprove({ runId, topic, decision, actor }, secret);
  return Response.json(result, { status: result.status });
}
