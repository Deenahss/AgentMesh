#!/usr/bin/env tsx
import "dotenv/config";
import { AgentRunner } from "@/agents/shared/runner";
import { isAuthorizedEvaluator } from "@/agents/shared/auth-stellar";
import { StellarTestnetClient } from "@/lib/stellar/client";
import {
  readSettlementPause,
  SettlementPausedError,
} from "@/lib/stellar/settlement-pause";
import { env } from "@/agents/shared/env";

const AGENT_NAME = "execution-node";
const AXL_PORT = 9005;
const A2A_PORT = 8005;

const runner = new AgentRunner(AGENT_NAME, AXL_PORT, A2A_PORT);

runner.skill("execute_intent", async (params, fromPeerId) => {
  const taskId = String(params.task_id ?? "unknown");
  const authPeer = String(params.requesting_peer ?? fromPeerId ?? "");

  if (authPeer && !(await isAuthorizedEvaluator(authPeer))) {
    await runner["emit"]({
      taskId,
      type: "stellar.authorized",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `Stellar role check FAILED for peer ${authPeer.slice(0, 12)}…`,
    });
    throw new Error("Unauthorized: calling peer is not a Stellar-registered evaluator");
  }

  await runner["emit"]({
    taskId,
    type: "stellar.authorized",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Stellar registry role check PASSED: evaluator",
  });

  if (!params.approved) {
    return { status: "skipped", reason: "risk rejected" };
  }

  const pause = readSettlementPause();
  if (pause.paused) {
    await runner["emit"]({
      taskId,
      type: "execution.paused",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `New settlements paused: ${pause.reason}`,
      data: {
        reason: pause.reason,
        source: pause.source,
        checkedAt: pause.checkedAt,
      },
    });
    return {
      status: "paused",
      reason: pause.reason,
      taskId,
      network: "stellar-testnet",
    };
  }

  runSettlement(taskId, params).catch((error) => {
    console.error("[execution-node] Stellar background execution failed:", error);
  });
  return { status: "accepted", taskId, network: "stellar-testnet" };
});

async function runSettlement(taskId: string, params: Record<string, unknown>) {
  const pause = readSettlementPause();
  if (pause.paused) {
    await runner["emit"]({
      taskId,
      type: "execution.paused",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `New settlements paused: ${pause.reason}`,
      data: {
        reason: pause.reason,
        source: pause.source,
        checkedAt: pause.checkedAt,
      },
    });
    return;
  }

  await runner["emit"]({
    taskId,
    type: "execution.requested",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Submitting XLM payment and audit digest to Stellar Testnet",
  });

  try {
    const client = new StellarTestnetClient(
      env.stellarExecutorSecret,
      env.stellarHorizonUrl
    );
    const result = await client.settleAndRecordAudit({
      taskId,
      destination: env.stellarExecutionDestination,
      amountXlm: env.stellarExecutionAmountXlm,
      participants: ["research-alpha", "risk-sentinel", AGENT_NAME],
      riskScore: params.risk_score as number | undefined,
      riskDecision: "approved",
      outcome: "Agent risk policy approved Stellar Testnet settlement",
    });

    await runner["emit"]({
      taskId,
      type: "execution.confirmed",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `tx ${result.txHash.slice(0, 14)}… confirmed in ledger ${result.ledger}`,
      data: {
        operationId: result.operationId,
        txHash: result.txHash,
        ledger: result.ledger,
        feeCharged: result.feeCharged,
        status: "succeeded",
        logs: [
          `payment ${result.amountXlm} XLM`,
          `audit key ${result.auditKey}`,
          `ledger ${result.ledger}`,
        ],
      },
    });

    await runner["emit"]({
      taskId,
      type: "audit.recorded",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: `${result.auditKey} recorded with SHA-256 digest`,
      data: { auditKey: result.auditKey, txHash: result.txHash },
    });

    await runner["emit"]({
      taskId,
      type: "task.completed",
      layer: "system",
      payloadPreview: "Stellar Testnet execution pipeline complete",
      data: {
        auditKey: result.auditKey,
        operationId: result.operationId,
        txHash: result.txHash,
        ledger: result.ledger,
      },
    });
  } catch (error) {
    if (error instanceof SettlementPausedError) {
      await runner["emit"]({
        taskId,
        type: "execution.paused",
        fromAgent: AGENT_NAME,
        layer: "stellar",
        payloadPreview: `New settlements paused: ${error.state.reason}`,
        data: {
          reason: error.state.reason,
          source: error.state.source,
          checkedAt: error.state.checkedAt,
        },
      });
      return;
    }
    await runner["emit"]({
      taskId,
      type: "execution.failed",
      fromAgent: AGENT_NAME,
      layer: "stellar",
      payloadPreview: error instanceof Error ? error.message : "Stellar execution failed",
    });
  }
}

runner.start();
console.log(`[execution-node] Stellar Testnet executor running — AXL :${AXL_PORT}`);
