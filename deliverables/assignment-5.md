# Assignment 5 — Multi-Agent Content Marketing System with Human Approval Governance

**Course:** MBA 290 — Agentic AI Systems
**Author:** Gonzalo Vasquez (gonzalovn93)
**Predecessor work:** Assignment 4 by Matías Garib — `MatiasGarib/Multi-Agent-Content-Marketing-System`
**This repo:** `gonzalovn93/content-marketing-agent`

---

## 1. Enterprise Context

The system is a daily content-marketing pipeline embedded inside Microsoft Corporation, with `github.blog` and the linked GitHub social channels (Twitter, LinkedIn, the developer newsletter) as the publication surface. The enterprise setting matters because GitHub is a Microsoft subsidiary: every customer-facing post is brand-affecting at the parent-company level, and a small set of disclosure rules and controls apply.

**Volume assumptions.** Three topics per business day, four channels per topic, ~260 business days per year. That works out to ~3,000 channel-level publications a year — modest absolute volume, but cumulative brand exposure that justifies a real review process.

**Stakeholders.**

| Role | Job in this system |
|---|---|
| Content Marketing Manager | Owns the editorial calendar; triggers the pipeline (cron or manual). |
| Editorial Reviewer | The Step 6 human gate — owns content quality, brand voice, SEO fit. |
| VP Developer Relations | The Step 8 human gate — owns publication authority and brand posture. |
| Brand Steward | Sets the brand rubric the BrandChecker agent scores against. Not in-flow per item. |
| Internal Audit | Reads `data/content-tracker.audit.csv` periodically to verify the decision chain is intact. Out-of-flow. |

**Approval hierarchy (all items).**

```
ContentGenerator → CriticReviewer → BrandChecker      (agents, advisory)
        ↓
Editorial Reviewer (Step 6)                           (human, accountable)
        ↓
VP Developer Relations (Step 8)                       (human, accountable)
        ↓
publishToGitHub (Step 9)                              (deterministic, single caller)
```

There is no Legal/CELA, CorpComms, or Scheduler tier in this design. The assignment specifies a two-human governance model (reviewer + VP), and adding more tiers for an MBA exercise would obscure the agent-vs-human boundary the rubric is graded on. A production deployment at scale would re-introduce those tiers; the spreadsheet schema and the approval-API pattern both extend cleanly to additional `*_decision` columns.

**Compliance considerations** (in scope):

- **SOX §802-style evidence retention.** `content-tracker.audit.csv` is append-only and replayable — every status transition writes a row with timestamp, actor, before/after value.
- **Reg FD-adjacent topics.** Topics that touch earnings, guidance, or named executives should never auto-publish. The current implementation handles this by gating *all* content behind the VP, who is expected to spike anything market-affecting. A production system would add a deterministic blocklist for terms like "guidance," "10-K," "MSFT" before the spreadsheet write — flagged in §8 as a known gap.
- **Separation of duties.** Reviewer and VP secrets are distinct (`REVIEWER_SECRET`, `VP_SECRET`) and the audit log records actor identity per transition. A single compromised credential cannot publish.
- **GDPR/CCPA.** Seed topics are non-personal product topics. No PII enters the pipeline. Out of scope as currently designed.

---

## 2. System Overview

The system extends the Assignment 4 pipeline (8 LLM agents that generate, review, and channel-adapt GitHub-flavored content) with a governance layer that makes publication conditional on two distinct human approvals. Every Assignment 4 agent and handoff contract is preserved unchanged. What changes is the orchestrator: the auto-publish path is removed, and a spreadsheet-driven approval pipeline takes its place. The full flow is nine steps, four agent calls, three deterministic automation steps, and two human gates.

The pipeline is restart-safe: the orchestrator does not hold any in-memory waiting state. The spreadsheet is the source of truth for what is awaiting which signature, and the approval handlers are pure functions of the row's current state. If the server crashes mid-flow, the spreadsheet says exactly where the item is.

---

## 3. Full Process Map

The 9 steps with actor, input, output, verification, approval, and logging for each. This table is the single source of truth for what each step does.

| # | Step | Actor | Input | Output | Verification | Approval | Logging |
|---|---|---|---|---|---|---|---|
| 1 | Generate content | `ContentGeneratorAgent` (`src/agents/content-generator.ts`) | `ValidatedTopic[]` (brand-approved topics) | `Draft[]` — Markdown + wordCount per topic | Word count ≥ 400 (one auto-retry under threshold); type-aware target lengths | None — agent output is advisory until Step 6 | `console.log` per draft; word count carried into spreadsheet row at Step 4 |
| 2 | Review content | `CriticReviewerAgent` (`src/agents/critic-reviewer.ts`) | `Draft[]` | `Review[]` with 4-dimension scores + revisionInstructions | Orchestrator re-enforces `passed = min(scores) ≥ 6`; max 2 revision cycles before flagging for human queue | None — agent output is advisory | Per-draft scores stored in spreadsheet row's content_type / brand_score adjacent fields; full scores would persist in `pipeline_outputs.review_scores` JSONB in a Postgres deployment |
| 3 | Brand check | `BrandCheckerAgent` (`src/agents/brand-checker.ts`) — runs in research tier (pre-generation) for token efficiency | `TopicPrioritizationResult.topics[]` | `ValidatedTopic[]` with `brandScore` 1–10 + `passed` boolean | `brandScore ≥ 6` to proceed; below 6 → topic is dropped before generation | None — agent output is advisory | `brand_score` column on spreadsheet row; written at Step 4 |
| 4 | Log to spreadsheet | `governance/spreadsheet.ts` — `logContent()` | ChannelAdapter output + brandScore (Step 3) + reviewScores (Step 2) | New row in `data/content-tracker.csv`, status = `reviewer_pending` | Header schema enforced (`HEADERS` const); row uniquely keyed by `run_id + topic`; CSV format validated | None | Mirror entry in `data/content-tracker.audit.csv` with `field=status, old="", new="reviewer_pending", actor="system"` |
| 5 | Alert reviewer | `governance/alerts.ts` — `sendReviewerAlert()` | Spreadsheet row | Email to `REVIEWER_EMAIL` (default `gonzalovn93@gmail.com`); subject `[Content Review] "<topic>" awaiting approval` | Recipient configured; row currently in `reviewer_pending`; alert payload includes one-click approve/reject links | None | Append to `data/alerts.log` with timestamp + recipient + body |
| 6 | Reviewer approves | Editorial Reviewer (human) → `POST /api/review/approve` | Run ID, topic, decision (`approved`/`rejected`), `x-reviewer-secret` header | Spreadsheet row updated: `reviewer_decision`, `status` ← `vp_pending` (on approve) or `rejected` | (1) `x-reviewer-secret` matches `REVIEWER_SECRET`; (2) row currently in `reviewer_pending` (else 409); (3) decision is one of two enums | **Editorial Reviewer** | Audit log: per-field row(s) with `actor="reviewer"`; reviewer alert dispatched if approve |
| 7 | Alert VP | `governance/alerts.ts` — `sendVpAlert()`, called by `reviewerApprove()` on success | Reviewer-approved row | Email to `VP_EMAIL`; subject `[VP Sign-off Needed] "<topic>" approved by editor` | Status currently `vp_pending`; reviewer's identity present in audit trail | None | Append to `data/alerts.log` |
| 8 | VP approves | VP Developer Relations (human) → `POST /api/review/vp-approve` | Run ID, topic, decision, `x-vp-secret` header | Spreadsheet row updated: `vp_decision`; on approve, `status ← published` after Step 9 succeeds | (1) `x-vp-secret` matches `VP_SECRET` (distinct from reviewer secret); (2) row currently `vp_pending` (else 409); (3) decision enum | **VP Developer Relations** | Audit log row with `actor="vp"`; if approve, calls `publishToGitHub()` |
| 9 | Publish | `publish/github-publish.ts` — `publishToGitHub()`, called only by `vpApprove()` on success | Run ID + topic → reads `data/staged/<runId>/<slug>.md` | Commit pushed to `published/<slug>.md`; URL written back into spreadsheet `published_url` | Staged file exists at `data/staged/<runId>/<slug>.md`; GITHUB_TOKEN present (else local fallback to `published/`); commit message includes `[run:<runId.slice(0,8)>]` | None — already approved upstream | Audit log: `status="published"`, `published="yes"`, `published_url=<url>`; published-notice email to both reviewer and VP |

The cleanest way to read this table: the **Approval** column is filled in for exactly two rows (Steps 6 and 8). That's the entire point of the design — every other step is either probabilistic agent work or deterministic infrastructure, and the only places where a named human accepts accountability are the two explicit gates.

---

## 4. Agent vs. Automation vs. Human Boundaries

The placement of each step in the matrix below is a *design decision*, not a default. The principle: agents are good at *judgment under ambiguity*, automation is good at *repeatability and audit*, humans are good at *accountability for consequences*. Each step lives in the column where its native strength dominates.

| Step | Type | Why this and not the other two |
|---|---|---|
| 1. Generate | Agent | Drafting is open-ended language generation. There is no deterministic algorithm that produces a 1,200-word tutorial from a topic title. Templating it would lose the SEO and voice quality. A human writing 12 channel items per day is not a job a content team would staff. |
| 2. Review | Agent | Multi-dimensional quality scoring against a rubric is the same problem class as drafting. The orchestrator wraps the agent output with a deterministic *gate* (`passed = min(scores) ≥ 6`), so the *scoring* is judgment but the *transition* is rule-based. |
| 3. Brand check | Agent | Brand-fit assessment is a sliding judgment against five GitHub principles, not a string match. We *could* use a deterministic blocklist for trademarked terms — and a production system should — but the brand score itself is a 1–10 spectrum that requires reading the topic in context. |
| 4. Log to spreadsheet | Automated | Pure data movement: take upstream agent outputs, fold them into a row, append. No judgment. We make this deterministic precisely because the spreadsheet is the audit record — it must be reproducible and tamper-evident. An agent here would inject non-determinism into the audit trail, which defeats the purpose. |
| 5. Alert reviewer | Automated | A fixed state transition triggers a fixed email. Putting an agent in the alert path would let an LLM decide *when* to escalate, which is exactly the control we don't want to delegate — the SLA is "every item alerts, deterministically, every time." |
| 6. Reviewer approves | Human-gated | This is the editorial accountability point. Brand voice and content quality on a customer-facing channel is the editor's job — they own the consequences when it goes wrong. The agent's review at Step 2 is *advice*; the editor's signature is the *decision*. An agent could imitate editorial judgment, but the company would lose named-person accountability. |
| 7. Alert VP | Automated | Same logic as Step 5: fixed state transition (`reviewer_pending → vp_pending`) triggers a fixed alert. Determinism here means the VP cannot "miss" an item because an LLM judged it not important enough to escalate. |
| 8. VP approves | Human-gated | This is the publication-authority point. Whatever ships under the brand reflects on company posture, and a VP — not a reviewer, not an agent — owns that. Distinct credential from the reviewer enforces separation of duties: a single compromised account cannot publish. |
| 9. Publish | Automated | Mechanical: take the staged Markdown, push it via the GitHub REST API. Determinism is critical because we want exactly-once publication — the same approved row must never publish twice, and an agent could make non-deterministic choices about file paths or commit messages. The interesting governance property is structural: `publishToGitHub()` is the *only* code path that writes to `published/`, and it has exactly one caller. |

---

## 5. Agent Definitions (inherited from Assignment 4)

All eight agents from Assignment 4 are reused unchanged — files copied verbatim into `src/agents/`. Full agent specifications, including failure modes and handoff contracts, live in the predecessor repo's `deliverables/assignment-4.md`.

| # | Agent | File | Role |
|---|---|---|---|
| 1 | KeywordResearcher | `keyword-researcher.ts` | 10 seed topics → 30 ranked keywords with intent classification |
| 2 | TopicPrioritizer | `topic-prioritizer.ts` | Top-3 topic selection with content-type assignment and cannibalization risk |
| 3 | BrandChecker | `brand-checker.ts` | 1–10 brand score against five GitHub principles; veto power on `score < 6` |
| 4 | ContentGenerator | `content-generator.ts` | Full draft per topic with type-aware word-count targets and a one-shot retry under the 400-word floor |
| 5 | CriticReviewer | `critic-reviewer.ts` | 4-dimension score; revision instructions on failure; veto power on `min(scores) < 6` |
| 6 | Editor | `editor.ts` | Copy-edit pass: voice, heading case, filler-word removal, paragraph length |
| 7 | ChannelAdapter | `channel-adapter.ts` | Four parallel channel variants (blog, Twitter, LinkedIn, newsletter) with angle-locked prompting |
| 8 | FeedbackAgent | `feedback-agent.ts` | Processes human reviewer decisions into structured learnings injected into the next run's TopicPrioritizer + ContentGenerator prompts |

**What changed for Assignment 5:** nothing in the agent files themselves. The change is at the orchestration layer — the post-ChannelAdapter auto-publish call is replaced by spreadsheet logging, alerting, and a hard pause until two distinct human signatures arrive.

---

## 6. New Governance Layer

Four new modules implement the governance layer.

- **`src/governance/spreadsheet.ts`** — append-only CSV tracker (`logContent`, `updateRow`, `getRow`). Every change is mirrored to a separate audit log so decisions are reconstructible field-by-field.
- **`src/governance/alerts.ts`** — `sendReviewerAlert` and `sendVpAlert` dispatchers. File-log stub by default, swap-in for `nodemailer` when SMTP env vars are set.
- **`src/governance/approval-api.ts`** — `reviewerApprove` and `vpApprove` handlers. Validate the relevant secret token, check current row status, update the row, and trigger the next stage (VP alert or publish). The two functions take *different* secrets, enforcing separation of duties at the credential layer.
- **`src/publish/github-publish.ts`** — `publishToGitHub`. The *only* code path in the system that writes to `published/`. Exactly one caller (`vpApprove` on success). Auditable by grep.

---

## 7. Guardrails, Alerts, and SLA Escalation

Every alert in this system is a triple: **recipient, trigger, response window**. If the response window expires, an escalation rule fires. The current implementation treats demo-mode escalation as an additional log entry; production would route to a backup approver and then a manager.

| Alert | Recipient | Trigger | Response window (SLA) | Escalation if no response |
|---|---|---|---|---|
| Reviewer alert | Editorial Reviewer (`REVIEWER_EMAIL`) | Spreadsheet row enters `status=reviewer_pending` (Step 4 → 5) | **48 hours** | At T+48h: re-send with `[ESCALATION]` subject prefix to the same address. At T+72h: escalate to backup editor (manager). At T+7 days: row is auto-marked `rejected` with note `stale_no_review`. |
| VP alert | VP Developer Relations (`VP_EMAIL`) | Reviewer approves (Step 6 → 7) | **24 hours** | At T+24h: re-send with `[ESCALATION]` prefix. At T+48h: escalate to VP's chief of staff or backup VP. At T+7 days: row auto-marked `rejected` with note `stale_no_vp`. |
| Published notice | Both reviewer and VP | VP approves (Step 8) and Step 9 publishes successfully | informational only | n/a |
| Audit-integrity alarm | Internal Audit (out-of-flow) | Hash of `content-tracker.audit.csv` does not match expected chain (production extension) | immediate | Internal Audit pages on-call; system flags any in-flight run as `audit_compromised` and refuses to publish |

**What "no response" means in code today:**

The demo writes alerts to `data/alerts.log` and console — no real timer fires. The escalation policy above is the documented contract; implementing the timer is a one-function addition (a cron-style sweep that reads `content-tracker.csv`, computes age in current state, and fires the next alert tier when thresholds cross). The cron sweep is intentionally *outside* the agent layer because it must be deterministic — escalation cannot depend on an LLM judgment about whether an item is "important enough" to chase.

**Why the SLAs are different (48h reviewer, 24h VP).** Reviewers see ~12 channel items per day; their bottleneck is reading. The VP sees only items that already cleared the reviewer — typically a smaller queue, but each item arrives with implicit urgency because the editor has already cleared it. The shorter VP SLA reflects that the editor's approval is the costly step; the VP gate should not become the new latency bottleneck.

---

## 8. Risk Mitigation

Six classes of risk worth designing for. Each row identifies *how the system detects the failure*, *what mitigation is in place*, *who gets escalated to*, and *the human override path*.

| Risk | Detection | Mitigation | Escalation | Human override |
|---|---|---|---|---|
| **Approval bypass attempt** — code path tries to publish without a VP-approved row | `publishToGitHub()` is invoked with a row whose `vp_decision != "approved"` or `status != "vp_pending"` | `vpApprove()` checks status before calling `publishToGitHub()`; the publish function itself reads the staged file and assumes upstream gate, but is only imported by `approval-api.ts` (grep-auditable) | Internal Audit alarm; the offending PR is rejected at code review | Admin-only — would require an explicit code change reviewed by a second engineer |
| **Same-model agent leniency** — CriticReviewer rubber-stamps drafts because both it and ContentGenerator run on `claude-sonnet-4-5` | Reviewer rejection rate climbs above baseline; per-dimension score variance compresses (all drafts scoring 7–8 across the board) | (a) Adversarial CriticReviewer prompt; (b) orchestrator re-enforces `passed = min(scores) ≥ 6` regardless of agent's `passed` field; (c) the human reviewer is the structural backstop | Managing editor notified; option to route CriticReviewer to a different model (`claude-haiku` or `claude-opus`) | Editorial reviewer's rejection always overrides the agent's `passed=true` |
| **Spreadsheet corruption** — concurrent writes to the CSV produce malformed rows | Read-time integrity check: each row must have exactly `HEADERS.length` fields; `run_id + topic` uniqueness enforced | Demo accepts last-writer-wins; production swaps to Google Sheets API with optimistic locking, or a transactional store with the same row shape | Internal Audit; the affected rows are quarantined and the run is reprocessed | Manual restore from `content-tracker.audit.csv` (which is append-only, so the canonical state is reconstructible) |
| **Stale approval** — reviewer or VP misses their SLA window | Cron sweep over `content-tracker.csv`: any row > 48h (reviewer) or 24h (VP) in `*_pending` triggers the escalation alert; > 7 days → auto-reject | See §7 escalation table | Backup approver, then their manager | Reviewer or VP can override `stale_no_review` / `stale_no_vp` flags within 24h of auto-rejection, in which case the row reverts to its previous state |
| **Compromised reviewer or VP credential** — same actor approves an unusual volume in a short window | Rate-limit: > 10 approvals from one secret in < 1 hour, or > 50 in 24 hours | Auto-pause approvals from that secret; require human re-auth | Internal Audit + Security; secret rotation | Token rotation with documented reason |
| **Auto-publish bug introduced by future commit** — someone adds a second caller of `publishToGitHub` outside `vpApprove` | CI lint rule: `publishToGitHub` may only be imported by `src/governance/approval-api.ts` and tests; any other importer fails the build | PR rejected automatically | Code review owner | Lint rule can be disabled only with `// codex-bypass: explicit-publish` and a documented justification, plus a security-review-required label |

The themes across these rows: every risk has both a *detection signal* (the system can tell something is wrong) and a *human in the override path* (the system never silently corrects itself). Where the system *can* self-recover (auto-rejecting a stale row), it leaves a reversible breadcrumb so the human override window is non-trivial.

---

## 9. Control Flow Architecture

The system is an event-sourced state machine. The "events" are spreadsheet row mutations; the "state" is the row's `status` column. The orchestrator does not hold any in-memory waiting state — it stages content and stops. The approval handlers are pure functions of (current row, decision, secret). This design is what makes the system restart-safe and what makes premature publication impossible.

**Three structural guards combine to block the bad outcome:**

1. **Spreadsheet status state machine.** The only legal transitions are:
   - `reviewer_pending → vp_pending` (on reviewer approve)
   - `reviewer_pending → rejected` (on reviewer reject)
   - `vp_pending → published` (on VP approve, after publish succeeds)
   - `vp_pending → rejected` (on VP reject)
   - `* → rejected` (on stale-sweep timeout)
   
   No transition to `published` exists from any state other than `vp_pending`. This is enforced inside `vpApprove()` by an explicit check before calling `publishToGitHub()`.

2. **Approval-API gate enforcement.** `vpApprove()` reads the current row and rejects with HTTP 409 if `status !== "vp_pending"`. The reviewer handler does the same against `reviewer_pending`. This means even if a malicious or buggy caller sends a VP approval for a row that has not yet cleared editorial, the request is structurally rejected before it can reach the publish path.

3. **Single-caller publish function.** `publishToGitHub()` is imported in exactly one place: `src/governance/approval-api.ts`. Agents have no transitive dependency on it. The orchestrator does not call it. This is a code-review-grep invariant — anyone reading the codebase can confirm publication cannot happen anywhere else by running:

   ```bash
   grep -rn "from.*publish/github-publish" src/ app/
   # → src/governance/approval-api.ts only
   ```

**What this prevents.** The Assignment 4 pipeline pushed to GitHub directly inside the orchestrator after `ChannelAdapter`. Any defect — agent regression, prompt injection, a wrong topic in the seed list — would land on the public surface within a single run. The Assignment 5 design makes that *structurally impossible*: there is no code path from `runGovernancePipeline()` to GitHub. The orchestrator can only stage; agents can only score. Two distinct human signatures, each gated by a separate secret, are the *necessary* and *sufficient* condition for a commit to land in `published/`.

```
runGovernancePipeline                 reviewerApprove           vpApprove
  ├─ runs all 8 agents                  ├─ checks                ├─ checks
  ├─ stages to data/staged/             │   reviewer_pending     │   vp_pending
  ├─ logContent() → row[reviewer_pending]   │                    │
  ├─ sendReviewerAlert()                ├─ updateRow → vp_pending├─ updateRow → published
  └─ returns                            └─ sendVpAlert()         └─ publishToGitHub() ←── ONLY caller
                                                                       └─ commit to published/
```

The pipeline is restart-safe because every transition is recorded. If the server crashes after Step 4 but before Step 5, the row is `reviewer_pending` and a re-send job can fire the alert. If it crashes mid-publish, the row stays `vp_pending` and re-running `vpApprove()` is idempotent against a row that is already `published`.

---

## 10. What Must Never Be Left to an Agent

A list of decisions that, by construction, the system never delegates to an LLM. Each is enforced structurally — not as a convention or a prompt instruction.

- **Final publication action.** Only `publishToGitHub()` writes to `published/`, and it has one caller (`vpApprove` on success). Agents have no `gh` token, no API access to that path. Even with prompt injection, an agent cannot publish.
- **VP signoff.** The signature comes from a credential the agent does not possess. The decision is recorded with `actor="vp"` from the authenticated request, not from any field a model can produce.
- **Reviewer signoff.** Same construction — separate credential, separate handler, separate audit-log actor name.
- **Audit-log mutations.** `data/content-tracker.audit.csv` is append-only. There is no `updateAuditRow()` function in `governance/spreadsheet.ts` and no caller could synthesize one without modifying the source. An LLM can only emit text; it cannot rewrite history.
- **Role assignment.** The `actor` field in the audit log is set from the authenticated token used on the request, not from any payload field the LLM could populate. A request with no valid secret cannot record an actor.
- **Spreadsheet status transitions.** The legal transitions in §9 are enforced in code, not in prompt. An LLM cannot move a row from `reviewer_pending` directly to `published` because (a) it has no API access, and (b) the function that would let it do so does not exist.
- **Irreversible commits to `published/`.** Once a commit lands on `main`, GitHub Actions, RSS readers, search engines, and CDN caches may have already indexed it. The two-human gate is the *last* reversible step; once both signatures are recorded and the commit pushes, undoing requires a new commit — and possibly a published correction. Agents are kept entirely out of this path because the irreversibility budget for an LLM mistake is too low.
- **Override of the override.** When the stale-sweep auto-rejects a row, only a reviewer or VP credential can revert it within the 24-hour window. An agent cannot. There is no "agent emergency mode."

The unifying theme: every decision with **legal, financial, brand, or reputational accountability** belongs to a named human, and every code path that could *circumvent* that accountability is gated by a credential the agent does not have. This is what the Assignment 4 → Assignment 5 transition is fundamentally about: not adding more agents, but *removing the agent from places it had no business being*.

---

## 11. Full Pipeline Flow Diagram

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

## 12. What This System Does Well, and Where It Would Fail

### What it gets right

1. **Structural enforcement of the publish path.** The single `publishToGitHub()` function is the only writer to `published/`. This is enforceable by code review and auditable by grep. Compare to the Assignment 4 design, where any code path could in principle call `pushToGitHub()` — the Assignment 5 design eliminates that class of mistake.
2. **Restart-safe approval state.** The spreadsheet is the source of truth for which items are awaiting which signature. The orchestrator process holds no waiting state. If the server crashes after staging but before alerting, the row is still `reviewer_pending` and the next process can re-emit the alert.
3. **Separation of duties between reviewer and VP.** Distinct API endpoints, distinct secrets, distinct audit-log actor names. The four-eyes principle is enforced at the credential layer, not just by convention.

### Where it would fail in production

1. **The "reviewer" and "VP" are both `gonzalovn93@gmail.com` in the demo.** Real separation of duties requires the two roles to be different humans, with different credentials, ideally on different identity providers. Production would wire these to SSO with role-based authorization, and the spreadsheet `actor` column would carry the IdP-verified identity rather than a self-claimed string. As-shipped, anyone with the demo VP secret can self-approve.
2. **The agent layer can quietly produce systematically biased content.** If `claude-sonnet-4-5` has a tonal lean — for or against any topic class — the human reviewer and VP would be the only check. Review fatigue at 12 items per day will catch some but not all. Production would add a second-model adversarial check (e.g., `claude-haiku` reviewing `sonnet`'s output) as a deterministic backstop and rate-limit reviewer throughput to keep their attention non-trivial.
3. **The spreadsheet has no concurrency control.** Two processes writing simultaneously — for example, a manual approval and a cron-triggered re-stage of the same item — can corrupt rows because the CSV writer reads-then-writes the entire file. A real implementation would either move to a transactional store with the same row-and-column shape (Postgres or Google Sheets API with optimistic locking), or put a single-writer queue in front of the CSV. Demo limitation; the moment the system handles >1 concurrent approval per second, the CSV becomes a real bug.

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
