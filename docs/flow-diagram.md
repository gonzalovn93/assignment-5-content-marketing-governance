# Full pipeline flow — 9 steps

```mermaid
flowchart TD
    Start([Cron / manual trigger]) --> A1
    subgraph Automated["AUTOMATED — runs on every kickoff"]
      A1[KeywordResearcher<br/>Agent · seed → 30 keywords]
      A2[TopicPrioritizer<br/>Agent · keywords → 3 topics]
      A3[BrandChecker<br/>Step 3 — Agent · brand score 1-10]
      G1{brand score ≥ 6?}
      A4[ContentGenerator<br/>Step 1 — Agent · drafts]
      A5[CriticReviewer<br/>Step 2 — Agent · 4-dim score]
      G2{all dims ≥ 6?}
      RevLoop[Revise · max 2 cycles]
      A6[Editor<br/>Agent · final copy-edit]
      A7[ChannelAdapter<br/>Agent · 4 channels]
      LOG[Step 4 — Spreadsheet log<br/>governance/spreadsheet.ts]
      ALERT_R[Step 5 — Reviewer alert<br/>governance/alerts.ts]
      STAGE[Stage to data/staged/&lt;runId&gt;/]
    end

    A1 --> A2 --> A3 --> G1
    G1 -->|no| FAIL1([drop topic])
    G1 -->|yes| A4 --> A5 --> G2
    G2 -->|no| RevLoop --> A4
    G2 -->|yes| A6 --> A7 --> STAGE --> LOG --> ALERT_R

    ALERT_R --> WAIT_R{{HUMAN GATE — Step 6<br/>reviewer approves in spreadsheet}}

    WAIT_R -->|reject| END_R([row.status = rejected])
    WAIT_R -->|approve| ALERT_V[Step 7 — VP alert<br/>governance/alerts.ts]

    ALERT_V --> WAIT_V{{HUMAN GATE — Step 8<br/>VP approves in spreadsheet}}
    WAIT_V -->|reject| END_V([row.status = rejected])
    WAIT_V -->|approve| PUB[Step 9 — Publish<br/>publish/github-publish.ts]
    PUB --> DONE([row.status = published<br/>commit pushed to /published/])

    style WAIT_R fill:#ffe8b3,stroke:#c98e00,stroke-width:2px
    style WAIT_V fill:#ffe8b3,stroke:#c98e00,stroke-width:2px
    style LOG fill:#cfe6ff,stroke:#1f6dc3
    style ALERT_R fill:#cfe6ff,stroke:#1f6dc3
    style ALERT_V fill:#cfe6ff,stroke:#1f6dc3
    style PUB fill:#cfe6ff,stroke:#1f6dc3
    style A1 fill:#dff5d8,stroke:#2a8a2a
    style A2 fill:#dff5d8,stroke:#2a8a2a
    style A3 fill:#dff5d8,stroke:#2a8a2a
    style A4 fill:#dff5d8,stroke:#2a8a2a
    style A5 fill:#dff5d8,stroke:#2a8a2a
    style A6 fill:#dff5d8,stroke:#2a8a2a
    style A7 fill:#dff5d8,stroke:#2a8a2a
```

**Legend**

- 🟩 Green — agent (probabilistic, judgment work)
- 🟦 Blue — automated infrastructure (deterministic, repeatable)
- 🟨 Amber — human approval gate (accountable decision)

## Why the gates are colored differently

The agents (green) do all the language work but cannot trigger publication. The infrastructure layer (blue) — spreadsheet logging, alerts, the publish path — is deterministic; same input always produces the same output. The amber gates are where named humans accept accountability and where the pipeline pauses indefinitely until a decision is recorded in the spreadsheet.

Pausing on a row, rather than holding the orchestrator process, lets the system survive restarts: the spreadsheet is the source of truth for what's awaiting which signature.
