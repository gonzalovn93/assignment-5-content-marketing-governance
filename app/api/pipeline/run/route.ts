/**
 * POST /api/pipeline/run  —  trigger a fresh content-marketing run.
 *
 * Calls the governance pipeline. The pipeline runs the 8 agents inherited
 * from Assignment 4, then stops at staging — it does NOT publish. Publish
 * only happens after VP approval via /api/review/vp-approve.
 */

import { runGovernancePipeline } from "../../../../src/orchestrator/daily-pipeline";

export async function POST(): Promise<Response> {
  const result = await runGovernancePipeline();
  return Response.json({ ok: true, result });
}
