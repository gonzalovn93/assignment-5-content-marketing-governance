/**
 * Publish step (Assignment 5 — Step 9)
 *
 * Pushes a final, VP-approved piece of content to the `published/` folder
 * of this repo via the GitHub REST API. This is the ONLY path that ever
 * writes to the publish surface — agents and the reviewer cannot trigger
 * it. The publish step is gated entirely on the spreadsheet showing
 * `vp_decision = approved`.
 *
 * Why this matters: in the original Assignment 4 pipeline, the orchestrator
 * pushed to GitHub automatically right after ChannelAdapter finished. That
 * meant any defect in the agent chain went straight to public surface.
 * Here, the publish path is decoupled — the agents stage content; only a
 * VP-approved row in the tracker can release it.
 *
 * Implementation:
 *   - Reads the staged content from `data/staged/<runId>/<slug>.md`. The
 *     orchestrator writes the staged file at the end of the automated run.
 *   - Pushes to GitHub via the existing `lib/github.ts` helper inherited
 *     from Assignment 4. If GITHUB_TOKEN is missing, falls back to a local
 *     filesystem write into `published/` so the demo runs offline.
 */

import * as fs from "fs";
import * as path from "path";
import { pushToGitHub } from "../lib/github";

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export type PublishResult = { ok: true; url: string } | { ok: false; error: string };

export async function publishToGitHub(input: { runId: string; topic: string }): Promise<PublishResult> {
  const slug = slugify(input.topic);
  const stagedPath = path.resolve(process.cwd(), "data", "staged", input.runId, `${slug}.md`);
  if (!fs.existsSync(stagedPath)) {
    return { ok: false, error: `Staged file not found: ${stagedPath}` };
  }
  const content = fs.readFileSync(stagedPath, "utf-8");
  const targetPath = `published/${slug}.md`;

  // Offline path — used in demo mode without a real GITHUB_TOKEN.
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPO) {
    const localTarget = path.resolve(process.cwd(), targetPath);
    fs.mkdirSync(path.dirname(localTarget), { recursive: true });
    fs.writeFileSync(localTarget, content);
    return { ok: true, url: `file://${localTarget}` };
  }

  try {
    await pushToGitHub(targetPath, content, `publish: ${slug} [run:${input.runId.slice(0, 8)}]`);
    const repo = process.env.GITHUB_REPO!;
    const branch = process.env.GITHUB_BRANCH ?? "main";
    return { ok: true, url: `https://github.com/${repo}/blob/${branch}/${targetPath}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
