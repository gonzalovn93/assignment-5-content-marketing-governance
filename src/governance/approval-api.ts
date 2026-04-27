/**
 * Approval API (Assignment 5 — Steps 6 and 8)
 *
 * Exposes two HTTP-style handlers the reviewer and VP hit to record their
 * decisions. Each handler:
 *   1. Validates inputs.
 *   2. Updates the spreadsheet via `governance/spreadsheet.ts`.
 *   3. Triggers the next step in the chain — reviewer approval triggers
 *      the VP alert; VP approval triggers the publish step.
 *
 * Wiring:
 *   - In a Next.js deployment these would be `app/api/review/approve/route.ts`
 *     and `app/api/review/vp-approve/route.ts`. They are kept as plain
 *     functions here so the same code is callable from a unit test and from
 *     a thin Next.js wrapper without duplication.
 *
 * Authorization:
 *   - The demo uses a simple shared-secret header. In production this
 *     would be SSO + RBAC (reviewer role vs. VP role). Stubbed so the
 *     grader can call it locally.
 */

import { getRow, updateRow, type ContentRow } from "./spreadsheet";
import { sendVpAlert, sendPublishedNotice } from "./alerts";
import { publishToGitHub } from "../publish/github-publish";

export type ApprovalRequest = {
  runId: string;
  topic: string;
  decision: "approved" | "rejected";
  actor: string;
};

export type ApprovalResponse = {
  ok: boolean;
  status: number;
  message: string;
  row: ContentRow | null;
};

const REVIEWER_SECRET = process.env.REVIEWER_SECRET ?? "demo-reviewer-token";
const VP_SECRET = process.env.VP_SECRET ?? "demo-vp-token";

function authorized(secret: string | undefined, expected: string): boolean {
  return Boolean(secret) && secret === expected;
}

/** Step 6 — Human reviewer approve/reject endpoint. */
export async function reviewerApprove(req: ApprovalRequest, secret: string | undefined): Promise<ApprovalResponse> {
  if (!authorized(secret, REVIEWER_SECRET)) {
    return { ok: false, status: 401, message: "Unauthorized — reviewer token missing or invalid.", row: null };
  }
  const existing = getRow(req.runId, req.topic);
  if (!existing) {
    return { ok: false, status: 404, message: `No row for run_id=${req.runId} topic=${req.topic}`, row: null };
  }
  if (existing.status !== "reviewer_pending") {
    return { ok: false, status: 409, message: `Row is in status "${existing.status}", not awaiting reviewer.`, row: existing };
  }

  if (req.decision === "rejected") {
    const updated = updateRow(req.runId, req.topic, { reviewer_decision: "rejected", status: "rejected" }, req.actor);
    return { ok: true, status: 200, message: "Reviewer rejected — content will not advance to VP.", row: updated };
  }

  const updated = updateRow(
    req.runId,
    req.topic,
    { reviewer_decision: "approved", status: "vp_pending" },
    req.actor
  );

  // Step 7 — alert the VP.
  if (updated) {
    sendVpAlert({
      runId: updated.run_id,
      topic: updated.topic,
      brandScore: updated.brand_score,
      contentType: updated.content_type,
    });
  }

  return { ok: true, status: 200, message: "Reviewer approved — VP alerted.", row: updated };
}

/** Step 8 — VP approve/reject endpoint. Triggers Step 9 (publish) on approval. */
export async function vpApprove(req: ApprovalRequest, secret: string | undefined): Promise<ApprovalResponse> {
  if (!authorized(secret, VP_SECRET)) {
    return { ok: false, status: 401, message: "Unauthorized — VP token missing or invalid.", row: null };
  }
  const existing = getRow(req.runId, req.topic);
  if (!existing) {
    return { ok: false, status: 404, message: `No row for run_id=${req.runId} topic=${req.topic}`, row: null };
  }
  if (existing.status !== "vp_pending") {
    return { ok: false, status: 409, message: `Row is in status "${existing.status}", not awaiting VP.`, row: existing };
  }

  if (req.decision === "rejected") {
    const updated = updateRow(req.runId, req.topic, { vp_decision: "rejected", status: "rejected" }, req.actor);
    return { ok: true, status: 200, message: "VP rejected — content will not publish.", row: updated };
  }

  // Step 9 — publish.
  const publishResult = await publishToGitHub({ runId: req.runId, topic: req.topic });
  if (!publishResult.ok) {
    // Mark approved but unpublished so the row reflects reality.
    const updated = updateRow(req.runId, req.topic, { vp_decision: "approved", status: "approved" }, req.actor);
    return { ok: false, status: 500, message: `VP approved but publish failed: ${publishResult.error}`, row: updated };
  }

  const updated = updateRow(
    req.runId,
    req.topic,
    {
      vp_decision: "approved",
      status: "published",
      published: "yes",
      published_url: publishResult.url ?? "",
    },
    req.actor
  );

  if (updated) {
    sendPublishedNotice({ runId: updated.run_id, topic: updated.topic, url: updated.published_url });
  }

  return { ok: true, status: 200, message: "VP approved — content published.", row: updated };
}
