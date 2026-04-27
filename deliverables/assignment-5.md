# Assignment 5 — Multi-Agent Content Marketing System with Human Approval Governance

**Course:** MBA 290 — Agentic AI Systems
**Author:** Gonzalo Vasquez (gonzalovn93)
**Predecessor work:** Assignment 4 by Matías Garib — `MatiasGarib/Multi-Agent-Content-Marketing-System`
**This repo:** `gonzalovn93/assignment-5-content-marketing-governance`

---

## 1. System Overview

This submission extends the Assignment 4 system (8 LLM agents that generate, review, and channel-adapt GitHub-flavored content) with a governance layer that makes publication conditional on two distinct human approvals. The architecture preserves every agent and handoff contract from Assignment 4 unchanged. What changes is the orchestrator: the auto-publish path is removed, and a spreadsheet-driven approval pipeline takes its place. The full flow is nine steps, four of which are agent calls, three of which are deterministic automation, and two of which are human gates.

**Step 1 — Generate content (agent).** `ContentGeneratorAgent` (`src/agents/content-generator.ts`) writes a full draft for each brand-approved topic, retrying once if the result falls under the 400-word floor. It is invoked by the orchestrator's generation tier.

**Step 2 — Review content (agent).** `CriticReviewerAgent` (`src/agents/critic-reviewer.ts`) scores each draft across four dimensions (accuracy, argument, SEO, tone). The orchestrator re-enforces `passed = min(scores) >= 6` and runs a max-two-cycle revision loop with `ContentGeneratorAgent` when scores fail.

**Step 3 — Brand check (agent).** `BrandCheckerAgent` (`src/agents/brand-checker.ts`) runs *before* generation in the inherited pipeline (it is part of the research tier — KeywordResearcher → TopicPrioritizer → BrandChecker — to avoid wasting tokens on topics that will fail the brand rubric). The brand score is the durable evidence that flows into the spreadsheet at Step 4. We discuss the rationale for this ordering in §3.

**Step 4 — Log to spreadsheet (automated).** Once `EditorAgent` and `ChannelAdapterAgent` complete, the orchestrator stages each piece of content to `data/staged/<runId>/<slug>.md` and writes a row to `data/content-tracker.csv` via `src/governance/spreadsheet.ts`. Columns: `run_id`, `topic`, `content_type`, `brand_score`, `status`, `reviewer_decision`, `vp_decision`, `published`, `published_url`, `created_at`, `updated_at`. Every change to the row is also appended to `data/content-tracker.audit.csv` so the decision history is reconstructible.

**Step 5 — Alert reviewer (automated).** `src/governance/alerts.ts` sends an email to the editorial reviewer (default `gonzalovn93@gmail.com`) summarizing the topic, brand score, and a link to the approval endpoint. In the demo this is a console + log-file stub; the same function calls `nodemailer.sendMail` when `SMTP_HOST` is set.

**Step 6 — Reviewer approval (human-gated).** The reviewer hits `POST /api/review/approve`, which is a thin wrapper around `reviewerApprove()` in `src/governance/approval-api.ts`. The handler updates the spreadsheet row to `reviewer_decision = approved` and `status = vp_pending`, then triggers Step 7. A reject moves the row to `status = rejected` and the chain stops.

**Step 7 — Alert VP (automated).** Triggered immediately by reviewer approval. Same dispatcher as Step 5, different recipient and subject line. The VP gets the same content snapshot the reviewer saw plus the reviewer's identity in the audit trail.

**Step 8 — VP approval (human-gated).** `POST /api/review/vp-approve` calls `vpApprove()` in the governance module. The VP secret token is *separate* from the reviewer secret to enforce separation of duties — a single compromised credential cannot publish content.

**Step 9 — Publish (automated).** On VP approval, `publishToGitHub()` in `src/publish/github-publish.ts` reads the staged file and pushes it to `published/<slug>.md` via the GitHub REST API helper inherited from Assignment 4. The publish step is the *only* code path in the system that ever writes to `published/`. If `GITHUB_TOKEN` is unset, the publish helper falls back to a local-filesystem write so the demo runs offline. The spreadsheet row is updated to `status = published`, `published = yes`, and `published_url` is filled in.

The pipeline is restart-safe: the orchestrator does not hold any in-memory waiting state. The spreadsheet is the source of truth for what is awaiting which signature, and the approval handlers are pure functions of the row's current state.

---

## 2. What's Automated vs. Human-Gated

The following table classifies each of the nine steps and explains the rationale. This is the core of the assignment — being explicit about *why* a step is one type rather than another.

| # | Step | Type | Rationale |
|---|---|---|---|
| 1 | Generate content | **Agent-based** | Drafting is open-ended natural-language generation. There is no deterministic algorithm that produces a 1,200-word tutorial from a topic title; the entire value of the agent is its judgment about phrasing, structure, and depth. Treating this as deterministic would mean templating, which loses the SEO and voice quality the channel needs. |
| 2 | Review content | **Agent-based** | Multi-dimensional quality scoring requires reading and judging prose against a rubric — the same problem class as drafting. The orchestrator wraps the agent's output with a deterministic re-check (`passed = min(scores) >= 6`) so the *gating decision* is rule-based, but the *scoring* itself is judgment work. |
| 3 | Brand check | **Agent-based** | Brand-fit assessment is closer to drafting than to a deterministic check — it requires reading the topic in the context of GitHub's five brand principles and forming a judgment. We *could* implement a deterministic blocklist for trademarked terms, but that's a different control. The brand agent provides a sliding 1-10 score that informs the human reviewer; the deterministic threshold (≥6) is what gates the next stage. |
| 4 | Log to spreadsheet | **Automated** | This is pure data movement: take the upstream agent outputs, fold them into a row, append to the sheet. No judgment. We make it deterministic (and append-only) precisely because the spreadsheet is the audit record — it must be reproducible and tamper-evident. An agent here would introduce non-determinism into the audit trail, which defeats the purpose. |
| 5 | Alert reviewer | **Automated** | Sending an email when a row enters `reviewer_pending` is a fixed transition: same inputs, same output. Putting an agent in the alerting path would let an LLM decide *when* to escalate, which is a control we explicitly do not want to delegate — the SLA contract is "every item alerts, deterministically." |
| 6 | Reviewer approves | **Human-gated** | This is the editorial accountability point. Brand voice and content quality on a customer-facing channel is the editor's job — they own the consequences. An agent could imitate editorial judgment, but the company would lose the named-person accountability that matters when something goes wrong. The agent's review (Step 2) is *advice*; the editor's signature is the *decision*. |
| 7 | Alert VP | **Automated** | Same logic as Step 5: a fixed state transition (`reviewer_pending` → `vp_pending` triggers the alert). Determinism here means the VP cannot "miss" an item by an LLM deciding it isn't important enough to escalate. |
| 8 | VP approves | **Human-gated** | This is the *publication-authority* point. Whatever goes out under the brand reflects on company posture, and a VP — not a reviewer, not an agent — owns that. This is also the point where separation of duties matters: the VP role is distinct from the reviewer role, with distinct credentials, so a single account compromise cannot publish. The presence of two human signatures creates the four-eyes principle. |
| 9 | Publish | **Automated** | The publish step itself is mechanical: take the staged Markdown, push it to GitHub via the REST API. Determinism is critical here because we want exactly-once publication: the same approved row should never publish twice, and an agent in this slot could make non-deterministic choices about file paths or commit messages. The interesting governance property is that the publish handler is the *only* code path that writes to `published/` — agents and the reviewer can't get there. The VP-approved row is the necessary and sufficient condition. |

A useful frame: agents are good at *judgment under ambiguity*, automation is good at *repeatability and audit*, humans are good at *accountability for consequences*. Each of the nine steps is in the column where its native strength lives.

---

## 3. Agent Definitions (inherited from Assignment 4)

All eight agents from Assignment 4 are reused unchanged — their files are copied verbatim into `src/agents/`. Full agent specifications, including failure modes and handoff contracts, live in the predecessor repo's `deliverables/assignment-4.md`. Brief summaries:

| # | Agent | File | Role |
|---|---|---|---|
| 1 | KeywordResearcher | `keyword-researcher.ts` | 10 seed topics → 30 ranked keywords with intent classification |
| 2 | TopicPrioritizer | `topic-prioritizer.ts` | Top-3 topic selection with content-type assignment and cannibalization risk |
| 3 | BrandChecker | `brand-checker.ts` | 1-10 brand score against five GitHub principles; veto power on `score < 6` |
| 4 | ContentGenerator | `content-generator.ts` | Full draft per topic with type-aware word-count targets and a one-shot retry under the 400-word floor |
| 5 | CriticReviewer | `critic-reviewer.ts` | 4-dimension score; revision instructions on failure; veto power on `min(scores) < 6` |
| 6 | Editor | `editor.ts` | Copy-edit pass: voice, heading case, filler-word removal, paragraph length |
| 7 | ChannelAdapter | `channel-adapter.ts` | Four parallel channel variants (blog, Twitter, LinkedIn, newsletter) with angle-locked prompting |
| 8 | FeedbackAgent | `feedback-agent.ts` | Processes human reviewer decisions into structured learnings injected into the next run's TopicPrioritizer + ContentGenerator prompts |

**What changed for Assignment 5:** nothing in the agent files themselves. The change is at the orchestration layer:

- The Assignment 4 orchestrator, after `ChannelAdapter`, called `pushToGitHub` directly and considered the run complete. The Assignment 5 orchestrator (`src/orchestrator/daily-pipeline.ts`) writes the same content to a *staging* folder, logs to the spreadsheet, fires a reviewer alert, and stops.
- The Assignment 4 system did have a human review UI that fed `FeedbackAgent`, but that review happened *after* publication and only influenced future runs. The Assignment 5 review is a *publication gate* — content cannot reach the public surface until it carries reviewer + VP signatures.

**Why Step 3 (brand check) runs before Step 1 (generation) in the implementation:** The assignment lists brand-checking as Step 3, after content is generated and reviewed. The inherited pipeline runs it earlier, in the research tier, to avoid burning tokens on a 1,200-word draft for a topic that fails the brand rubric. The brand score that lands in the spreadsheet at Step 4 is the same artifact the spec asks for — the only difference is *when* it was computed. We considered re-running brand-check against the final generated copy as a "Step 3.5" but rejected it: same-model leniency bias means the post-generation brand score would correlate with the agent's own writing rather than independently evaluating it. The pre-generation topic-level score is the more independent signal.

---

## 4. New Governance Layer

Four modules are net-new for Assignment 5. Each one corresponds to a specific step in the spec, and each is deliberately small — the goal of the assignment is to be explicit about agent-vs-automated-vs-human boundaries, not to ship enterprise infrastructure.

### 4.1 Spreadsheet logging — `src/governance/spreadsheet.ts`

**Trigger:** orchestrator calls `logContent()` once per `ChannelAdapter` output, after staging the file to disk.

**What gets logged:** `run_id`, `topic`, `content_type`, `brand_score`, `status` (initially `reviewer_pending`), and timestamps. The reviewer and VP decisions are added later via `updateRow()` calls.

**Why deterministic, not agent-based:** The spreadsheet is the audit record. The whole point of having an audit record is that the same upstream events always produce the same row. An LLM in this slot would introduce *interesting* but non-reproducible logging — the kind of thing that makes legal counsel nervous. We also keep the writer append-only at the audit-log level (`content-tracker.audit.csv`) so any change to a row is reconstructible field-by-field.

**Implementation note:** the demo uses a CSV file because (a) it runs offline for the grader, (b) a CSV opens in Google Sheets natively, and (c) replacing `logContent()` with a Google Sheets API call is a one-function swap. The `pushToGoogleSheets()` stub in the same file shows where the swap-in goes.

### 4.2 Reviewer alert — `src/governance/alerts.ts`

**Trigger:** orchestrator calls `sendReviewerAlert()` immediately after the spreadsheet write.

**Content:** an email titled `[Content Review] "<topic>" awaiting approval` with the brand score, content type, run ID, and a link that POSTs the approve/reject decision to the API. The email body is the minimum needed for the reviewer to make the decision without having to dig into other systems.

**Mock implementation:** appends to `data/alerts.log` and `console.log`s. The same function dispatches via `nodemailer` when `SMTP_HOST` is set. The grader can verify the alert fired by reading `data/alerts.log` after running the pipeline.

**Why this is automated, not agent-based:** the alert content is templated from the spreadsheet row. There is no judgment to apply — every item that enters `reviewer_pending` must alert, full stop. An LLM here is at best redundant and at worst a missed escalation.

### 4.3 VP approval flow — Steps 7 + 8

**Trigger:** the reviewer's approval API call hits `reviewerApprove()`, which on success updates the row to `vp_pending` and synchronously calls `sendVpAlert()`. The VP gets the same content snapshot plus a separate API endpoint and a separate auth secret.

**Endpoint:** `POST /api/review/vp-approve` (Next.js wrapper at `app/api/review/vp-approve/route.ts`). The handler validates the VP secret, updates `vp_decision`, sets `status = published` on approval, and triggers the publish step.

**What the VP sees:** the same email format as the reviewer alert, with the subject prefix `[VP Sign-off Needed]`. In a UI version of this system the VP would see the editorial reviewer's name in the audit trail; the demo only shows the reviewer decision in the spreadsheet but the architecture supports the full chain.

**Why two distinct gates:** brand-voice quality (the reviewer's call) and publication authority (the VP's call) are different decisions with different blast radii. A reviewer can approve a piece that's polished but the VP might still pull it because of a market timing concern the reviewer wasn't tracking. Collapsing the two gates into one would lose that signal.

### 4.4 Final publish step — `src/publish/github-publish.ts`

**Trigger:** invoked from `vpApprove()` only, after the VP secret is validated and the row's `vp_decision` is set to approved.

**What gets published:** the staged Markdown file at `data/staged/<runId>/<slug>.md` (written by the orchestrator at the end of the automated run) is pushed to `published/<slug>.md` via the GitHub REST API. The commit message includes `[run:<first-8-chars>]` so every published file traces back to its origin run.

**Where:** the `published/` folder of this very repo (`gonzalovn93/assignment-5-content-marketing-governance`). For a real product we'd target a separate marketing-content repo, but for the assignment a single repo is fine and simpler to grade.

**Critical design property:** `publishToGitHub()` is the *only* function in the system that writes to `published/`. The agents have no `gh` access. The orchestrator does not push. This makes publish-path enforcement structural rather than convention-based — you can audit the codebase by grepping for the function name and finding exactly one caller (the VP-approval handler).

---

## 5. Full Pipeline Flow Diagram

A standalone version with color coding is in [`docs/flow-diagram.md`](../docs/flow-diagram.md). Repeated here for inline reference:

```mermaid
flowchart TD
    Start([Cron / manual trigger]) --> A1
    subgraph Automated["AUTOMATED — runs on every kickoff"]
      A1[KeywordResearcher Agent]
      A2[TopicPrioritizer Agent]
      A3[BrandChecker - Step 3]
      G1{brand score >= 6?}
      A4[ContentGenerator - Step 1]
      A5[CriticReviewer - Step 2]
      G2{all dims >= 6?}
      RevLoop[Revise · max 2 cycles]
      A6[Editor Agent]
      A7[ChannelAdapter Agent]
      LOG[Step 4 — Spreadsheet log]
      ALERT_R[Step 5 — Reviewer alert]
      STAGE[Stage to data/staged/]
    end
    A1 --> A2 --> A3 --> G1
    G1 -->|no| FAIL1([drop topic])
    G1 -->|yes| A4 --> A5 --> G2
    G2 -->|no| RevLoop --> A4
    G2 -->|yes| A6 --> A7 --> STAGE --> LOG --> ALERT_R
    ALERT_R --> WAIT_R{{HUMAN GATE — Step 6 reviewer}}
    WAIT_R -->|reject| END_R([rejected])
    WAIT_R -->|approve| ALERT_V[Step 7 — VP alert]
    ALERT_V --> WAIT_V{{HUMAN GATE — Step 8 VP}}
    WAIT_V -->|reject| END_V([rejected])
    WAIT_V -->|approve| PUB[Step 9 — Publish]
    PUB --> DONE([row.status = published])
```

---

## 6. What This System Does Well, and Where It Would Fail

### What it gets right

1. **Structural enforcement of the publish path.** The single `publishToGitHub()` function is the only writer to `published/`. This is enforceable by code review and auditable by grep. Compare to the Assignment 4 design, where any code path could in principle call `pushToGitHub()` — the Assignment 5 design eliminates that class of mistake.
2. **Restart-safe approval state.** The spreadsheet is the source of truth for which items are awaiting which signature. The orchestrator process holds no waiting state. If the server crashes after staging but before alerting, the row is still `reviewer_pending` and the next process can re-emit the alert. If a server crashes mid-publish, the spreadsheet row stays `vp_pending` until publish succeeds, so re-runs are safe.
3. **Separation of duties between reviewer and VP.** Distinct API endpoints, distinct secrets, distinct audit-log actor names. The four-eyes principle is enforced at the credential layer, not just by convention.

### Where it would fail in production

1. **The "reviewer" and "VP" are both `gonzalovn93@gmail.com` in the demo.** Real separation of duties requires the two roles to be different humans, with different credentials, ideally on different identity providers. Production would wire these to SSO with role-based authorization, and the spreadsheet `actor` column would carry the IdP-verified identity rather than a self-claimed string. As-shipped, anyone with the demo VP secret can self-approve.
2. **The agent layer can quietly produce systematically biased content.** If `claude-sonnet-4-5` has a tonal lean — for or against any topic class — the human reviewer and VP would be the only check. They will not catch every drift, especially if 3 items per day land in their inbox and review fatigue sets in. The Assignment 4 `FeedbackAgent` mitigates this *over time* by feeding learnings back into the prompt, but it does not catch a single bad item before it reaches the VP. A production deployment would want a second-model adversarial check (e.g., `claude-haiku` reviewing `sonnet`'s output) as a deterministic backstop, plus rate-limiting on the reviewer to keep their attention non-trivial.
3. **The spreadsheet has no concurrency control.** Two processes writing simultaneously (e.g., a manual approval and a cron-triggered re-stage of the same item) can corrupt rows because the CSV writer reads-then-writes the entire file. A real implementation would either (a) move to a transactional store with the same row-and-column shape (Postgres or Google Sheets API with optimistic locking), or (b) put a single-writer queue in front of the CSV. We accepted this as a demo limitation; the moment the system handles >1 concurrent approval per second, the CSV becomes a real bug.

---

## Appendix: How to verify the system end-to-end

```bash
# 1. Run the automated pipeline (Steps 1-5)
npm run pipeline

# 2. Inspect what was logged and alerted
cat data/content-tracker.csv
cat data/alerts.log
ls data/staged/<runId>/

# 3. Reviewer approval (Step 6) — triggers Step 7 VP alert
curl -X POST http://localhost:3000/api/review/approve \
  -H "x-reviewer-secret: demo-reviewer-token" \
  -H "content-type: application/json" \
  -d '{"run_id":"<RUN_ID>","topic":"<TOPIC>","decision":"approved"}'

cat data/alerts.log   # should now contain a VP alert

# 4. VP approval (Step 8) — triggers Step 9 publish
curl -X POST http://localhost:3000/api/review/vp-approve \
  -H "x-vp-secret: demo-vp-token" \
  -H "content-type: application/json" \
  -d '{"run_id":"<RUN_ID>","topic":"<TOPIC>","decision":"approved"}'

ls published/         # should now contain <slug>.md
cat data/content-tracker.csv   # row.status = published
cat data/content-tracker.audit.csv   # full decision history
```
