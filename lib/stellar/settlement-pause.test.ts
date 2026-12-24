import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Keypair, type TransactionSource } from "@stellar/stellar-sdk";
import {
  StellarTestnetClient,
  type SettlementHorizon,
  type SettlementSigner,
} from "./client";
import {
  admitSettlement,
  assertSettlementAllowed,
  pausedExecutionResult,
  readSettlementPause,
  requiresSettlement,
  SETTLEMENT_PAUSE_ENV,
  SETTLEMENT_PAUSE_FILE_ENV,
  SettlementPausedError,
  type SettlementPauseState,
} from "./settlement-pause";

const ALLOWED: SettlementPauseState = {
  paused: false,
  reason: "test allows settlement",
  source: "default",
  checkedAt: new Date().toISOString(),
};

const PAUSED: SettlementPauseState = {
  paused: true,
  reason: "maintenance window",
  source: "file",
  checkedAt: new Date().toISOString(),
};

type StubHarness = {
  client: StellarTestnetClient;
  state: { signs: number; submits: number; loads: number };
};

function stubClient(pause: () => SettlementPauseState): StubHarness {
  const sourceKeypair = Keypair.random();
  const state = { signs: 0, submits: 0, loads: 0 };
  const source: TransactionSource = {
    accountId: () => sourceKeypair.publicKey(),
    sequenceNumber: () => "1",
    incrementSequenceNumber: () => undefined,
  };
  const signer: SettlementSigner = {
    publicKey: () => sourceKeypair.publicKey(),
    sign: () => {
      state.signs += 1;
    },
  };
  const server: SettlementHorizon = {
    loadAccount: async () => {
      state.loads += 1;
      return source;
    },
    fetchBaseFee: async () => 100,
    submitTransaction: async () => {
      state.submits += 1;
      return { hash: "a".repeat(64), ledger: 42, successful: true };
    },
  };
  return {
    client: new StellarTestnetClient("", undefined, { signer, server, pause }),
    state,
  };
}

function settlementRequest() {
  return {
    taskId: "pause-check-01",
    destination: Keypair.random().publicKey(),
    amountXlm: "0.0000001",
    participants: ["research-alpha", "risk-sentinel", "execution-node"],
    riskScore: 2,
    riskDecision: "approved" as const,
    outcome: "Test settlement",
  };
}

function withTempPauseFile(
  content: unknown,
  run: (file: string) => Promise<void> | void
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentmesh-pause-"));
  const file = path.join(dir, "settlement-pause.json");
  const previous = process.env[SETTLEMENT_PAUSE_FILE_ENV];
  process.env[SETTLEMENT_PAUSE_FILE_ENV] = file;
  fs.writeFileSync(
    file,
    typeof content === "string" ? content : JSON.stringify(content)
  );
  return Promise.resolve()
    .then(() => run(file))
    .finally(() => {
      if (previous === undefined) delete process.env[SETTLEMENT_PAUSE_FILE_ENV];
      else process.env[SETTLEMENT_PAUSE_FILE_ENV] = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

test("pause before admission blocks new settlement tasks", async () => {
  await withTempPauseFile({ paused: true, reason: "maintenance window" }, () => {
    const state = readSettlementPause();
    assert.equal(state.paused, true);
    assert.equal(state.source, "file");
    assert.equal(state.reason, "maintenance window");
    assert.throws(() => assertSettlementAllowed(state), SettlementPausedError);
  });
});

test("invalid pause configuration fails closed", async () => {
  const previous = process.env[SETTLEMENT_PAUSE_ENV];
  try {
    delete process.env[SETTLEMENT_PAUSE_FILE_ENV];
    process.env[SETTLEMENT_PAUSE_ENV] = "definitely-not-a-boolean";
    const fromEnv = readSettlementPause();
    assert.equal(fromEnv.paused, true);
    assert.match(fromEnv.reason, /Invalid AGENTMESH_SETTLEMENT_PAUSED/);
  } finally {
    if (previous === undefined) delete process.env[SETTLEMENT_PAUSE_ENV];
    else process.env[SETTLEMENT_PAUSE_ENV] = previous;
  }

  await withTempPauseFile("{not-json", () => {
    const state = readSettlementPause();
    assert.equal(state.paused, true);
    assert.match(state.reason, /not valid JSON/);
  });
});

test("pause before signing never reaches the signer or Horizon", async () => {
  let reads = 0;
  const { client, state } = stubClient(() => {
    reads += 1;
    return reads === 1 ? ALLOWED : PAUSED;
  });

  await assert.rejects(
    () => client.settleAndRecordAudit(settlementRequest()),
    SettlementPausedError
  );
  assert.equal(state.signs, 0);
  assert.equal(state.submits, 0);
  assert.equal(reads, 2);
});

test("an already-submitted payment still confirms without replay", async () => {
  let submitted = false;
  let reads = 0;
  const sourceKeypair = Keypair.random();
  const source: TransactionSource = {
    accountId: () => sourceKeypair.publicKey(),
    sequenceNumber: () => "1",
    incrementSequenceNumber: () => undefined,
  };
  let submits = 0;
  const client = new StellarTestnetClient("", undefined, {
    signer: { publicKey: () => sourceKeypair.publicKey(), sign: () => undefined },
    server: {
      loadAccount: async () => source,
      fetchBaseFee: async () => 100,
      submitTransaction: async () => {
        submits += 1;
        submitted = true;
        return { hash: "b".repeat(64), ledger: 9, successful: true };
      },
    },
    pause: () => {
      reads += 1;
      return submitted ? PAUSED : ALLOWED;
    },
  });

  const result = await client.settleAndRecordAudit(settlementRequest());
  assert.equal(result.txHash, "b".repeat(64));
  assert.equal(result.ledger, 9);
  assert.equal(submits, 1);
  assert.equal(reads, 2);
});

test("re-enabling the local pause file restores settlement", async () => {
  await withTempPauseFile({ paused: true, reason: "operator pause" }, async (file) => {
    const { client, state } = stubClient(readSettlementPause);

    await assert.rejects(
      () => client.settleAndRecordAudit(settlementRequest()),
      SettlementPausedError
    );
    assert.equal(state.signs, 0);
    assert.equal(state.submits, 0);

    fs.writeFileSync(file, JSON.stringify({ paused: false }));

    const result = await client.settleAndRecordAudit(settlementRequest());
    assert.equal(result.ledger, 42);
    assert.equal(state.signs, 1);
    assert.equal(state.submits, 1);
  });
});

test("read-only tasks stay available while settlements are paused", async () => {
  assert.equal(requiresSettlement("research"), false);
  assert.equal(requiresSettlement("execution-request"), true);

  await withTempPauseFile({ paused: true, reason: "maintenance window" }, async () => {
    const { client, state } = stubClient(readSettlementPause);

    async function runCategory(category: string): Promise<string> {
      const admission = admitSettlement(category);
      if (!admission.allowed) {
        return admission.kind === "read-only" ? "completed" : "paused";
      }
      await client.settleAndRecordAudit(settlementRequest());
      return "settled";
    }

    for (const category of ["research", "risk-analysis", "wallet-monitoring"]) {
      assert.equal(await runCategory(category), "completed");
    }
    assert.equal(state.signs, 0);
    assert.equal(state.submits, 0);

    assert.equal(await runCategory("execution-request"), "paused");
    assert.deepEqual(admitSettlement("research", PAUSED), {
      allowed: false,
      kind: "read-only",
    });
    assert.deepEqual(admitSettlement("execution-request", PAUSED), {
      allowed: false,
      kind: "paused",
      state: PAUSED,
    });
    assert.deepEqual(admitSettlement("execution-request", ALLOWED), {
      allowed: true,
    });
    assert.equal(state.signs, 0);
    assert.equal(state.submits, 0);
  });

  const blocked = pausedExecutionResult("read-only-01", PAUSED);
  assert.equal(blocked.status, "queued");
  assert.equal(blocked.blockedReason, "maintenance window");
  assert.equal(blocked.txHash, undefined);
});
