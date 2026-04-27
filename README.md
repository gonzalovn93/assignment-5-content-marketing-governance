# Assignment 5 — Multi-Agent Content Marketing System with Human Approval Governance

**Course:** MBA 290 — Agentic AI Systems
**Author:** Gonzalo Vasquez (gonzalovn93)

A reworking of Assignment 4 into a 9-step content-marketing system that draws an explicit line between automated agent work, deterministic infrastructure, and human-gated governance.

**Repo:** `gonzalovn93/content-marketing-agent`
→ Submission document: [`deliverables/assignment-5.md`](deliverables/assignment-5.md)

---

## What's new vs. Assignment 4

Assignment 4 (the predecessor repo, by Matías Garib) implemented an 8-agent content pipeline that auto-pushed final content to GitHub. Assignment 5 keeps every one of those agents but rewires the publish path so the system requires two distinct human approvals — an editorial reviewer and a VP — before anything reaches the public surface.

Inherited unchanged from Assignment 4:

- 8 agents in `src/agents/` (KeywordResearcher, TopicPrioritizer, BrandChecker, ContentGenerator, CriticReviewer, Editor, ChannelAdapter, FeedbackAgent)
- Agent handoff contracts and the 2-cycle critic revision loop

Added for Assignment 5 (the governance layer):

- `src/governance/spreadsheet.ts` — append-only CSV tracker, the source of truth for who approved what
- `src/governance/alerts.ts` — reviewer + VP email-alert dispatcher (file-log stub)
- `src/governance/approval-api.ts` — reviewer and VP approval handlers
- `src/publish/github-publish.ts` — the only path that writes to `published/`
- `src/orchestrator/daily-pipeline.ts` — replaces the old auto-publish orchestrator with one that stages content and stops at the governance boundary

---

## The 9-step flow

| # | Step | Type | Module |
|---|---|---|---|
| 1 | Generate content | Agent | `src/agents/content-generator.ts` |
| 2 | Review content | Agent | `src/agents/critic-reviewer.ts` |
| 3 | Brand check | Agent | `src/agents/brand-checker.ts` |
| 4 | Log to spreadsheet | Automated | `src/governance/spreadsheet.ts` |
| 5 | Alert reviewer | Automated | `src/governance/alerts.ts` |
| 6 | Reviewer approves | Human-gated | `src/governance/approval-api.ts` |
| 7 | Alert VP | Automated | `src/governance/alerts.ts` |
| 8 | VP approves | Human-gated | `src/governance/approval-api.ts` |
| 9 | Publish | Automated | `src/publish/github-publish.ts` |

See [`deliverables/assignment-5.md`](deliverables/assignment-5.md) §2 for the full classification and rationale.

---

## Run it locally

```bash
npm install
cp .env.example .env.local
# fill in ANTHROPIC_API_KEY (required) — the rest are optional and have offline stubs

# run the automated pipeline (steps 1-5)
npm run pipeline

# the pipeline writes:
#   data/content-tracker.csv         → spreadsheet rows (one per content item)
#   data/alerts.log                  → reviewer alerts (Step 5)
#   data/staged/<runId>/<slug>.md    → staged content awaiting approval

# act as the reviewer (Step 6)
curl -X POST http://localhost:3000/api/review/approve \
  -H "x-reviewer-secret: demo-reviewer-token" \
  -H "content-type: application/json" \
  -d '{"run_id":"<RUN_ID>","topic":"<TOPIC>","decision":"approved"}'

# act as the VP (Step 8) — triggers Step 9 publish
curl -X POST http://localhost:3000/api/review/vp-approve \
  -H "x-vp-secret: demo-vp-token" \
  -H "content-type: application/json" \
  -d '{"run_id":"<RUN_ID>","topic":"<TOPIC>","decision":"approved"}'
```

Without `GITHUB_TOKEN` the publish step writes to `published/` on the local filesystem so the demo runs offline.

---

## Repo layout

```
.
├── README.md
├── deliverables/
│   └── assignment-5.md          ← graded submission document
├── docs/
│   └── flow-diagram.md          ← Mermaid diagram of all 9 steps
├── app/api/                     ← thin Next.js wrappers around governance handlers
│   ├── pipeline/run/route.ts
│   └── review/
│       ├── approve/route.ts
│       └── vp-approve/route.ts
├── src/
│   ├── agents/                  ← 8 agents inherited from Assignment 4
│   ├── orchestrator/
│   │   └── daily-pipeline.ts    ← runs agents, stages, alerts — does NOT publish
│   ├── governance/
│   │   ├── spreadsheet.ts       ← Step 4 — CSV / Google Sheets adapter
│   │   ├── alerts.ts            ← Steps 5 + 7 — email alert dispatcher
│   │   └── approval-api.ts      ← Steps 6 + 8 — reviewer + VP handlers
│   ├── publish/
│   │   └── github-publish.ts    ← Step 9 — only path that writes to published/
│   └── lib/                     ← Anthropic client, GitHub helper, types (from A4)
└── data/                        ← runtime artifacts (gitignored except for .gitkeep)
    ├── content-tracker.csv
    ├── content-tracker.audit.csv
    ├── alerts.log
    └── staged/<runId>/
```

---

## What's a stub vs. real

To stay honest with the grader:

- **Spreadsheet:** real CSV at `data/content-tracker.csv`. The Google Sheets adapter is stubbed — the same `logContent`/`updateRow` functions are called, but the network sync is a no-op when `GSHEETS_ID` is unset.
- **Email alerts:** real append to `data/alerts.log` and `console.log`. SMTP transport is stubbed; in production the same `sendReviewerAlert` / `sendVpAlert` functions would call `nodemailer.sendMail`.
- **Reviewer + VP authorization:** shared-secret tokens (`demo-reviewer-token`, `demo-vp-token`). Production would be SSO with separate roles to enforce separation of duties.
- **Publish:** real if `GITHUB_TOKEN` and `GITHUB_REPO` are set; falls back to writing to `published/` on local disk otherwise.

The 8 inherited agents call the real Anthropic API and need a valid `ANTHROPIC_API_KEY`. They are not stubbed.
