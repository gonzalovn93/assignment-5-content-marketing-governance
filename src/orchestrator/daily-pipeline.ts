/**
 * Governance pipeline orchestrator (Assignment 5)
 *
 * Differences from the Assignment 4 orchestrator (`src/pipeline/daily-pipeline.ts`
 * in the original repo):
 *
 *   1. The pipeline NO LONGER pushes to GitHub at the end. Instead it
 *      stages each finished article into `data/staged/<runId>/<slug>.md`
 *      and stops. Publication only happens via `src/publish/github-publish.ts`,
 *      which is invoked by the VP-approval handler.
 *   2. After ChannelAdapter completes, the orchestrator logs each item to
 *      the spreadsheet (`governance/spreadsheet.ts`) and fires a reviewer
 *      alert (`governance/alerts.ts`).
 *   3. Postgres-backed audit calls are stubbed out — the spreadsheet is the
 *      source of truth for governance, and `data/content-tracker.audit.csv`
 *      is the append-only audit log.
 *
 * The 8 agents themselves are unchanged from Assignment 4. This is an
 * orchestration-layer change, not an agent-layer change.
 */

import * as fs from "fs";
import * as path from "path";
import { runKeywordResearcherAgent } from "../agents/keyword-researcher";
import { runTopicPrioritizerAgent } from "../agents/topic-prioritizer";
import { runBrandCheckerAgent } from "../agents/brand-checker";
import { runContentGeneratorAgent } from "../agents/content-generator";
import { runCriticReviewerAgent } from "../agents/critic-reviewer";
import { runEditorAgent } from "../agents/editor";
import { runChannelAdapterAgent } from "../agents/channel-adapter";
import { logContent } from "../governance/spreadsheet";
import { sendReviewerAlert } from "../governance/alerts";
import type {
  PipelineContext,
  ValidatedTopic,
  ContentGenerationResult,
  Draft,
} from "../lib/types";

const SEED_TOPICS: string[] = [
  "GitHub Actions CI/CD automation",
  "GitHub Copilot AI coding assistant",
  "open source contribution workflow",
  "code review best practices",
  "GitHub security vulnerability scanning",
  "developer productivity tools",
  "Git branching strategies",
  "GitHub Pages static site deployment",
  "software development collaboration",
  "DevOps automation pipelines",
];

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function formatStagedFile(
  adapted: { topic: string; channels: { blog: string; twitter_thread: string[]; linkedin: string; developer_newsletter: string } },
  meta: { date: string; type: string; brandScore: number; runId: string }
): string {
  const { topic, channels } = adapted;
  return `# ${topic}

> Generated: ${meta.date} | Type: ${meta.type} | Brand score: ${meta.brandScore}/10 | Run: ${meta.runId}
> Status: STAGED — awaiting reviewer + VP approval before publication.

---

## Blog post

${channels.blog}

---

## Twitter thread

${channels.twitter_thread.join("\n\n")}

---

## LinkedIn

${channels.linkedin}

---

## Newsletter blurb

${channels.developer_newsletter}
`;
}

function stageFile(runId: string, topic: string, body: string): void {
  const dir = path.resolve(process.cwd(), "data", "staged", runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${slugify(topic)}.md`), body);
}

export async function runGovernancePipeline(): Promise<{
  runId: string;
  runDate: string;
  itemsStaged: number;
  itemsLogged: number;
  itemsAlerted: number;
}> {
  const runId = crypto.randomUUID();
  const runDate = new Date().toISOString().split("T")[0];
  const ctx: PipelineContext = { runId, date: runDate, seedTopics: SEED_TOPICS, feedbackContext: "" };

  console.log(`\n[Pipeline] Start ${runId} (${runDate})`);

  // Research tier — sequential.
  const keywords = await runKeywordResearcherAgent(ctx);
  const topics = await runTopicPrioritizerAgent(ctx, keywords);
  const brand = await runBrandCheckerAgent(ctx, topics);
  const approved: ValidatedTopic[] = brand.validated.filter((v) => v.passed);
  if (approved.length === 0) {
    console.warn("[Pipeline] No topics passed brand check.");
    return { runId, runDate, itemsStaged: 0, itemsLogged: 0, itemsAlerted: 0 };
  }

  // Generation tier — sequential with revision loop (lifted from A4 unchanged).
  const revisionCycles = new Map<string, number>();
  const humanReviewQueue: string[] = [];
  let activeDrafts: ContentGenerationResult = await runContentGeneratorAgent(ctx, approved);
  let reviewResult = await runCriticReviewerAgent(ctx, activeDrafts);
  let failed = reviewResult.reviews.filter((r) => !r.passed);

  while (failed.length > 0) {
    const needRev: ValidatedTopic[] = [];
    const revMap = new Map<string, string>();
    for (const r of failed) {
      const cycle = (revisionCycles.get(r.topic) ?? 0) + 1;
      revisionCycles.set(r.topic, cycle);
      if (cycle >= 2) {
        if (!humanReviewQueue.includes(r.topic)) humanReviewQueue.push(r.topic);
      } else {
        const t = approved.find((a) => a.title === r.topic);
        if (t && r.revisionInstructions) {
          needRev.push(t);
          revMap.set(r.topic, r.revisionInstructions);
        }
      }
    }
    activeDrafts = { drafts: activeDrafts.drafts.filter((d) => !humanReviewQueue.includes(d.topic)) };
    if (needRev.length === 0) break;
    const revised = await runContentGeneratorAgent(ctx, needRev, revMap);
    const revisedMap = new Map<string, Draft>(revised.drafts.map((d) => [d.topic, d]));
    activeDrafts = { drafts: activeDrafts.drafts.map((d) => revisedMap.get(d.topic) ?? d) };
    const revisedTitles = new Set(needRev.map((t) => t.title));
    const reReview = await runCriticReviewerAgent(ctx, {
      drafts: activeDrafts.drafts.filter((d) => revisedTitles.has(d.topic)),
    });
    for (const r of reReview.reviews) {
      const i = reviewResult.reviews.findIndex((x) => x.topic === r.topic);
      if (i >= 0) reviewResult.reviews[i] = r;
    }
    failed = reviewResult.reviews.filter(
      (r) => !r.passed && !humanReviewQueue.includes(r.topic) && (revisionCycles.get(r.topic) ?? 0) < 2
    );
  }
  for (const r of reviewResult.reviews) {
    if (!r.passed && !humanReviewQueue.includes(r.topic)) {
      humanReviewQueue.push(r.topic);
      activeDrafts = { drafts: activeDrafts.drafts.filter((d) => d.topic !== r.topic) };
    }
  }
  const passedDrafts: ContentGenerationResult = {
    drafts: activeDrafts.drafts.filter((d) => reviewResult.reviews.find((r) => r.topic === d.topic)?.passed !== false),
  };
  if (passedDrafts.drafts.length === 0) {
    console.warn("[Pipeline] No drafts passed review.");
    return { runId, runDate, itemsStaged: 0, itemsLogged: 0, itemsAlerted: 0 };
  }

  const edited = await runEditorAgent(ctx, passedDrafts);
  const adapted = await runChannelAdapterAgent(ctx, edited);

  // ── Governance layer ───────────────────────────────────────────────────────
  let staged = 0,
    logged = 0,
    alerted = 0;
  for (const item of adapted.adapted) {
    const brandInfo = brand.validated.find((v) => v.title === item.topic);
    const topicInfo = approved.find((t) => t.title === item.topic);
    const meta = {
      date: runDate,
      runId,
      brandScore: brandInfo?.brandScore ?? 0,
      type: topicInfo?.type ?? "blog_post",
    };

    // Stage to disk — never directly to publish/.
    stageFile(runId, item.topic, formatStagedFile(item, meta));
    staged++;

    // Step 4: log to spreadsheet.
    logContent({
      runId,
      topic: item.topic,
      contentType: meta.type,
      brandScore: meta.brandScore,
    });
    logged++;

    // Step 5: alert reviewer.
    sendReviewerAlert({
      runId,
      topic: item.topic,
      brandScore: meta.brandScore,
      contentType: meta.type,
    });
    alerted++;
  }

  console.log(`[Pipeline] Done ${runId} — staged=${staged} logged=${logged} alerted=${alerted}`);
  return { runId, runDate, itemsStaged: staged, itemsLogged: logged, itemsAlerted: alerted };
}

// CLI entry — `npx tsx src/orchestrator/daily-pipeline.ts`
if (require.main === module) {
  runGovernancePipeline()
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
