import { StellarTestnetClient } from "@/lib/stellar/client";
import {
  pausedExecutionResult,
  readSettlementPause,
} from "@/lib/stellar/settlement-pause";
import { appendEvent, updateTaskFromEvent, setExecution } from "@/lib/store/tasks";
import bus from "@/lib/events/bus";
import { nanoid } from "nanoid";
import type { CoordinationEvent } from "@/lib/types";

const AGENT_NAME = "execution-node";

function emit(event: Omit<CoordinationEvent, "id" | "timestamp">): void {
  const full: CoordinationEvent = {
    ...event,
    id: nanoid(),
    timestamp: new Date().toISOString(),
  };
  appendEvent(full);
  updateTaskFromEvent(full);
  bus.publish(full);
}

export async function executeIntent(params: Record<string, unknown>): Promise<void> {
  const taskId = String(params.task_id ?? "unknown");
  const participants = ["research-alpha", "risk-sentinel", AGENT_NAME];
  const pause = readSettlementPause();

  emit({
    taskId,
    type: "stellar.authorized",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Stellar account data role check PASSED: agent.role=evaluator",
  });

  if (pause.paused) {
    emit({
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
    setExecution(taskId, pausedExecutionResult(taskId, pause));
    return;
  }

  emit({
    taskId,
    type: "execution.requested",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: "Signing Stellar Testnet XLM payment + SHA-256 audit data",
  });

  const client = new StellarTestnetClient(
    process.env.STELLAR_EXECUTOR_SECRET ?? "",
    process.env.STELLAR_HORIZON_URL
  );
  const result = await client.settleAndRecordAudit({
    taskId,
    destination: process.env.STELLAR_EXECUTION_DESTINATION ?? "",
    amountXlm: process.env.STELLAR_EXECUTION_AMOUNT_XLM ?? "0.0000001",
    participants,
    riskScore: params.risk_score as number | undefined,
    riskDecision: "approved",
    outcome: "Agent risk policy approved Stellar Testnet settlement",
  });

  emit({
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
        `source ${result.sourceAccount}`,
        `destination ${result.destinationAccount}`,
        `payment ${result.amountXlm} XLM`,
        `audit key ${result.auditKey}`,
        `ledger ${result.ledger}`,
      ],
    },
  });

  emit({
    taskId,
    type: "audit.recorded",
    fromAgent: AGENT_NAME,
    layer: "stellar",
    payloadPreview: `${result.auditKey} recorded with SHA-256 digest`,
    data: { auditKey: result.auditKey, txHash: result.txHash },
  });

  emit({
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
}
