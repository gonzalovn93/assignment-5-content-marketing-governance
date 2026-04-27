/**
 * POST /api/review/approve  —  reviewer approves or rejects a content item.
 *
 * Thin Next.js wrapper over `governance/approval-api.ts`. The handler is
 * deliberately small: it parses the request, hands off to the governance
 * layer, and shapes the response. All business logic lives in the
 * governance module so the same code can be unit-tested.
 *
 * Auth: shared-secret header `x-reviewer-secret`. Production would be SSO
 * with a Reviewer role.
 */

import { reviewerApprove } from "../../../../src/governance/approval-api";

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
  const actor = body.actor ?? "reviewer";
  const secret = req.headers.get("x-reviewer-secret") ?? undefined;

  if (!runId || !topic) {
    return Response.json({ ok: false, message: "run_id and topic are required" }, { status: 400 });
  }

  const result = await reviewerApprove({ runId, topic, decision, actor }, secret);
  return Response.json(result, { status: result.status });
}
