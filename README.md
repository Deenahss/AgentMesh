# AgentMesh

<img align="right" src="./public/AgentMesh.jpg" alt="AgentMesh logo" width="124" />

[![CI](https://github.com/gurcankrgg/AgentMesh/actions/workflows/ci.yml/badge.svg)](https://github.com/gurcankrgg/AgentMesh/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
![Network](https://img.shields.io/badge/network-Stellar%20Testnet-7c3aed)
![Status](https://img.shields.io/badge/status-experimental-f59e0b)
[![Security policy](https://img.shields.io/badge/security-policy-0f766e)](SECURITY.md)

**AgentMesh is a web app for delegating a payment to AI agents and verifying the result on Stellar Testnet.** You submit a task in plain English. A research agent prepares structured findings, an evaluator makes an explicit approve-or-reject decision, and an executor can act on that decision. When approved, the executor signs one Stellar transaction that sends the configured XLM payment and records the decision, score, and audit digests alongside it.

An AI response can say “payment sent.” AgentMesh gives you a live task timeline, the evaluator’s rationale, and a transaction hash you can check yourself. The same ledger receipt shows both the transfer and the audit entries. If the evaluator rejects the task, the workflow ends without sending a payment.

Built for **Stellar Meridian 2026**. Stellar provides the agent registry, native XLM settlement, and the public receipt. The repo also includes a Gensyn AXL demo for encrypted peer-to-peer messaging across separate agent processes.

[Live app](https://agent-mesh-snowy.vercel.app/) · [Testnet receipt](#confirmed-testnet-transaction) · [Run locally](#quick-start) · [Architecture](#architecture) · [Contribute](CONTRIBUTING.md) · [Maintainers](MAINTAINERS.md) · [Changelog](CHANGELOG.md)

> [!IMPORTANT]
> AgentMesh is an experimental, Testnet-only reference implementation. It is
> not audited, does not support Mainnet, and must not be used with production
> funds. The ledger proves that the payment and audit entries committed in one
> transaction; it does not prove that an agent's research or risk judgment was
> correct.

## Project status

| Area | Current evidence | Boundary |
| --- | --- | --- |
| Agent workflow | Research → evaluation → execution pipeline with visible events | Model output remains untrusted application input |
| Stellar settlement | Public successful transaction with one payment and three audit entries | Testnet and one-stroop smoke value only |
| Agent discovery | Horizon account data resolves configured roles and capabilities | The configured account list is still a trust root |
| AXL transport | Local four-node encrypted mesh demo | Optional; hosted dashboard uses the direct pipeline fallback |
| Persistence | Transaction receipt persists on Stellar | Task timeline is in memory and clears on restart |
| Maintenance | Typecheck, lint, unit test, production build, dependency audit, and Go tests in CI | Single-maintainer project with no production adoption claim |

## From task to transaction

| Step | What happens |
| --- | --- |
| Submit | Choose **Execution Request** on the dashboard and describe the payment you want evaluated. |
| Discover | The orchestrator loads the configured Stellar accounts through Horizon and identifies the researcher, evaluator, and executor by role. |
| Research | `research-alpha` uses `analyze_token` to turn the prompt into structured findings for the evaluator. |
| Evaluate | `risk-sentinel` uses `score_risk` to return a score and rationale. The demo policy approves a score of **6/10 or higher**. |
| Settle | For an approved task, `execution-node` signs a native XLM payment and three `manageData` operations in one envelope. |
| Verify | The task page shows the transaction hash, ledger number, and a link to the Stellar Expert testnet explorer. |

The prompt guides the assessment. The server sets the payment amount and recipient through `STELLAR_EXECUTION_AMOUNT_XLM` and `STELLAR_EXECUTION_DESTINATION`.

## Confirmed testnet transaction

You can inspect the settlement client’s smoke-test receipt without running the app or creating an account. The signed transaction paid **0.0000001 XLM** (one stroop) in testnet ledger **5973063**. Its memo is `agentmesh:meridiansmok`.

| Operation | What to look for |
| --- | --- |
| 1. Native XLM payment | The source, destination, and transfer amount |
| 2. `audit.meridiansmok.sha256` | The 32-byte SHA-256 digest of the task’s audit payload |
| 3. `audit.meridiansmok.risk` | `approved:10`, the decision and score used for this smoke test |
| 4. `audit.meridiansmok.agents` | A separate SHA-256 digest of the participant list |

The four operations commit together. The transaction hash is enough to locate the payment and audit records in the same envelope. The execution digest is a fingerprint of the audit payload, which includes the task ID, participant names, decision, score, outcome, and completion timestamp.

[Inspect the confirmed transaction on Stellar Expert](https://stellar.expert/explorer/testnet/tx/3892b4b5cc4f08d7c093a61ee5411e0712a3ea3a8725ba40ad85d78c7e2eb063) · [Read the four operations from Horizon](https://horizon-testnet.stellar.org/transactions/3892b4b5cc4f08d7c093a61ee5411e0712a3ea3a8725ba40ad85d78c7e2eb063/operations)

## Quick start

You'll need Node.js **22.12+**, pnpm, and a Groq or Anthropic API key to run the research and evaluation skills.

```bash
pnpm install
pnpm stellar:bootstrap
pnpm stellar:verify
```

Bootstrap creates or reuses four disposable Testnet accounts, funds missing accounts through Friendbot, and writes the three agent profiles to Stellar. It saves the testnet seeds in the ignored `.env.local` file. Add `GROQ_API_KEY` or `ANTHROPIC_API_KEY` to that file. If both are set, AgentMesh selects Groq.

Start the backend and web app together from the repository root.

```bash
pnpm dev:stack
```

To run them in separate terminals, use `pnpm server:dev` for Express and `pnpm dev` for Next.js.

Open the [local dashboard](http://localhost:3000/dashboard), select **Execution Request**, and submit a task.

- **Title** · Evaluate a one-stroop XLM transfer
- **Prompt** · Evaluate whether to approve the configured one-stroop XLM payment on Stellar Testnet. Summarize the relevant risks and explain the decision.

On the task page, follow discovery, research, and evaluation. If approved, open the explorer link and check that the payment and audit entries appear together. You can check backend availability at [localhost:4000/health](http://localhost:4000/health).

## Architecture

```mermaid
flowchart LR
    UI["Next.js dashboard"] <-->|"Task API and live events"| API["Express orchestrator"]
    API -->|"Read agent roles"| H["Stellar Horizon"]
    API --> R["research-alpha"]
    R --> E["risk-sentinel"]
    E -->|"Approved"| X["Stellar settlement client"]
    E -->|"Rejected"| Stop["End task"]
    X -->|"One signed transaction"| H
    H --> L["Stellar Testnet ledger"]
```

Express runs the dashboard workflow, invokes the skills directly, and streams their progress through Server-Sent Events. The agent registry and settlement client use the Stellar SDK to read Horizon account data and submit signed transactions. The task timeline lives in backend memory and clears on restart. The transaction receipt is recorded on Stellar Testnet.

### Stellar agent registry

Each configured agent has a Stellar G-address. The roster comes from `STELLAR_AGENT_ACCOUNTS` and the account data describes what each agent does. The same profile can carry the peer ID used by the separate AXL demo.

| Account data key | Used for |
| --- | --- |
| `agent.name` | Human-readable agent name |
| `agent.role` | Researcher, evaluator, or executor selection |
| `agent.capabilities` and `agent.skills` | Advertised capabilities and skill names |
| `axl.peer_id` | Mapping a Stellar account to a peer in the AXL mesh |

### AXL mesh demo

The separate mesh demo runs four AXL nodes for the orchestrator and the three agent processes. It uses the registered peer IDs to address agents over encrypted A2A transport. The dashboard quick start uses the Express pipeline shown above.

With Go **1.25.5** (or automatic Go toolchain downloads enabled) and Make installed, build and start the mesh from the project root.

```bash
make -C axl/source build
pnpm axl:start
pnpm axl:verify
pnpm agents:all
```

The topology check covers AXL nodes on ports `9002`–`9005`. The three agents listen for forwarded A2A requests on ports `8003`–`8005`.

The AXL implementation under `axl/source` is a snapshot of the upstream Gensyn
project, not original AgentMesh code. See [third-party notices](THIRD_PARTY_NOTICES.md)
for provenance and the unresolved upstream licensing boundary.

### Local AXL simulator

Delegated-task development normally needs the optional AXL stack and several
nodes. The opt-in simulator replaces that stack with a single local HTTP server
that implements the `topology`, `send`, `recv`, and `a2a` endpoints used by
[`lib/axl/client.ts`](./lib/axl/client.ts). Peers, inboxes, and scripted replies
come from deterministic fixtures, and fixture execution never calls Stellar or a
model provider.

```bash
pnpm axl:simulate
# leave it running for manual multi-agent work
pnpm axl:simulate -- --keep-alive
```

The demo selects an ephemeral port (`AXL_SIMULATOR_PORT` overrides it), prints a
topology snapshot, exchanges a raw message, and runs the `analyze_token` and
`score_risk` scripted replies. `pnpm test` includes an integration test that
starts the simulator on an ephemeral port, covers delay, missing-peer, and
disconnect behavior, and shuts it down without leaving a listener behind.

## Operator settlement pause

Operators can stop new Testnet settlements without stopping discovery, history,
research, or risk scoring. The pause is server-side only and is checked twice:
when a task is admitted to the settlement boundary and again immediately before
the transaction is signed. Already-submitted transactions finish confirmation,
and existing receipts are never removed or replayed.

Configure the pause with either control:

| Control | Behavior |
| --- | --- |
| `AGENTMESH_SETTLEMENT_PAUSED` | `true`/`1`/`yes`/`on` pauses; `false`/`0`/`no`/`off` or unset resumes. Read per settlement check; a change needs a server restart. |
| `AGENTMESH_SETTLEMENT_PAUSE_FILE` | Path to a JSON file, defaulting to `.agentmesh/settlement-pause.json`. Re-read on every check, so edits apply without a restart. |

The pause file shape is:

```json
{ "paused": true, "reason": "maintenance window" }
```

When the file exists it overrides the environment value. Invalid environment
values and malformed pause files fail closed (paused). Paused execution requests
remain queued with an explicit reason in the execution panel, while read-only
task categories complete without a settlement attempt. The running state is
available from `GET /settlement/pause` on the backend and through
`GET /api/settlement/pause` in the web app.

## What the receipt proves

The settlement envelope gives observers a narrow, independently checkable
claim:

- the configured source paid the configured destination;
- the payment and three audit entries succeeded or failed atomically;
- the stored SHA-256 values fingerprint a specific audit payload and participant
  list; and
- the risk decision and score written to the account are readable from Horizon.

It does **not** prove that the source data was complete, the model was honest,
the policy was appropriate, or the human-readable rationale was true. Those
remain application and governance concerns. This distinction is part of the
protocol boundary, not a documentation disclaimer added after the fact.

## Configuration

| Variable | Purpose |
| --- | --- |
| `STELLAR_AGENT_ACCOUNTS` | Comma-separated Testnet G-addresses for the three agent accounts |
| `STELLAR_EXECUTOR_SECRET` | Server-side Testnet seed that signs the payment and audit transaction |
| `STELLAR_EXECUTION_DESTINATION` | Recipient G-address, set to the orchestrator account by bootstrap |
| `STELLAR_EXECUTION_AMOUNT_XLM` | Payment amount, defaulting to `0.0000001` |
| `STELLAR_HORIZON_URL` | Horizon endpoint, defaulting to public Stellar Testnet |
| `AGENTMESH_SETTLEMENT_PAUSED` | Server-side pause for new settlements; unset or `false` allows them |
| `AGENTMESH_SETTLEMENT_PAUSE_FILE` | Optional JSON pause file, defaulting to `.agentmesh/settlement-pause.json` |
| `GROQ_API_KEY` or `ANTHROPIC_API_KEY` | LLM provider credentials for research and evaluation |
| `BACKEND_URL` | Express base URL used by Next.js, defaulting to `http://localhost:4000` |

See [.env.example](./.env.example) for the full environment template. Settlement is configured for Stellar Testnet.

## Development

```bash
pnpm check
pnpm audit --prod

cd axl/source
go test ./...
```

| Path | Contents |
| --- | --- |
| [`app/`](./app) | Next.js dashboard, agent directory, and task views |
| [`server/`](./server) | Express workflow, task API, and event stream |
| [`agents/`](./agents) | Research, risk, and execution skills and A2A processes |
| [`lib/stellar/`](./lib/stellar) | Horizon-backed registry, settlement client, and operator pause guard |
| [`lib/axl/`](./lib/axl) | AXL HTTP client and the local transport simulator |
| [`axl/`](./axl) | AXL source and local mesh configuration |
| [`scripts/`](./scripts) | Testnet bootstrap, identity verification, and mesh scripts |

[Architecture notes](./ARCHITECTURE.md) · [Stellar Testnet runbook](./STELLAR_TESTNET.md) · [AXL transport docs](./axl/source/README.md)

## Maintaining AgentMesh

[Gurcan Karagoz (`@gurcankrgg`)](https://github.com/gurcankrgg) is the repository
owner and primary maintainer. The maintenance surface spans the Next.js UI,
Express orchestration service, model adapters, Stellar transaction signer,
Horizon registry, AXL transport integration, deployments, dependency updates,
security reports, and contributor review.

The project is intentionally explicit about current limits: there are no
production users, package-download claims, or Mainnet guarantees. Public
evidence should precede stronger claims.

Current priorities:

- [ ] durable, restart-safe task and event persistence;
- [ ] execution idempotency and replay protection;
- [ ] adversarial model-output and authorization tests;
- [ ] key rotation and incident-response runbooks;
- [ ] independently repeatable Testnet execution evidence; and
- [ ] a reviewed licensing boundary for AgentMesh and the AXL snapshot.

Focused contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md), use
the pull-request checklist, and report vulnerabilities through the private
process in [SECURITY.md](SECURITY.md).

## License

Original AgentMesh code is available under the [MIT License](LICENSE).
The vendored `axl/source` snapshot is excluded from that grant and remains
subject to its upstream terms. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
before redistributing AXL source or binaries.
