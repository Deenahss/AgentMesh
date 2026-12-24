import { createHash } from "node:crypto";
import {
  Asset,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  type Transaction,
  type TransactionSource,
} from "@stellar/stellar-sdk";
import { STELLAR_TESTNET } from "./config";
import {
  assertSettlementAllowed,
  readSettlementPause,
  type SettlementPauseState,
} from "./settlement-pause";

export type SettlementSigner = {
  publicKey(): string;
  sign(transaction: Transaction): void;
};

export type SettlementHorizon = {
  loadAccount(publicKey: string): Promise<TransactionSource>;
  fetchBaseFee(): Promise<number>;
  submitTransaction(transaction: Transaction): Promise<{
    hash: string;
    ledger: number;
    successful: boolean;
  }>;
};

export type StellarClientOptions = {
  server?: SettlementHorizon;
  signer?: SettlementSigner;
  pause?: () => SettlementPauseState;
};

export type SettlementRequest = {
  taskId: string;
  destination: string;
  amountXlm: string;
  participants: string[];
  riskScore?: number;
  riskDecision: "approved" | "rejected";
  outcome: string;
};

export type SettlementResult = {
  operationId: string;
  txHash: string;
  ledger: number;
  feeCharged: string;
  auditKey: string;
  sourceAccount: string;
  destinationAccount: string;
  amountXlm: string;
};

export class StellarTestnetClient {
  private readonly server: SettlementHorizon;
  private readonly signer: SettlementSigner;
  private readonly pauseReader: () => SettlementPauseState;

  constructor(
    secret: string,
    horizonUrl = STELLAR_TESTNET.horizonUrl,
    options: StellarClientOptions = {}
  ) {
    if (options.signer) {
      this.signer = options.signer;
    } else {
      if (!secret) {
        throw new Error("STELLAR_EXECUTOR_SECRET is required for testnet execution");
      }
      const keypair = Keypair.fromSecret(secret);
      this.signer = {
        publicKey: () => keypair.publicKey(),
        sign: (transaction) => transaction.sign(keypair),
      };
    }
    this.server = options.server ?? new Horizon.Server(horizonUrl);
    this.pauseReader = options.pause ?? readSettlementPause;
  }

  get publicKey(): string {
    return this.signer.publicKey();
  }

  async settleAndRecordAudit(request: SettlementRequest): Promise<SettlementResult> {
    if (!StrKey.isValidEd25519PublicKey(request.destination)) {
      throw new Error("STELLAR_EXECUTION_DESTINATION must be a valid G... account");
    }

    assertSettlementAllowed(this.pauseReader());

    const source = await this.server.loadAccount(this.publicKey);
    const baseFee = await this.server.fetchBaseFee();
    const auditKey = `audit.${sanitizeTaskId(request.taskId)}`;
    const auditPayload = JSON.stringify({
      taskId: request.taskId,
      participants: request.participants,
      riskScore: request.riskScore,
      riskDecision: request.riskDecision,
      outcome: request.outcome,
      completedAt: new Date().toISOString(),
    });
    const auditDigest = createHash("sha256").update(auditPayload).digest();
    const participantDigest = createHash("sha256")
      .update(request.participants.join(","))
      .digest("hex");

    const transaction = new TransactionBuilder(source, {
      fee: String(baseFee),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: request.destination,
          asset: Asset.native(),
          amount: request.amountXlm,
        })
      )
      .addOperation(Operation.manageData({ name: `${auditKey}.sha256`, value: auditDigest }))
      .addOperation(
        Operation.manageData({
          name: `${auditKey}.risk`,
          value: `${request.riskDecision}:${request.riskScore ?? "n/a"}`,
        })
      )
      .addOperation(
        Operation.manageData({
          name: `${auditKey}.agents`,
          value: participantDigest,
        })
      )
      .addMemo(Memo.text(`agentmesh:${sanitizeTaskId(request.taskId)}`.slice(0, 28)))
      .setTimeout(60)
      .build();

    assertSettlementAllowed(this.pauseReader());
    this.signer.sign(transaction);
    const result = await this.server.submitTransaction(transaction);
    if (!result.successful) {
      throw new Error(`Stellar transaction ${result.hash} was not successful`);
    }

    return {
      operationId: auditKey,
      txHash: result.hash,
      ledger: result.ledger,
      feeCharged: transaction.fee,
      auditKey,
      sourceAccount: this.publicKey,
      destinationAccount: request.destination,
      amountXlm: request.amountXlm,
    };
  }
}

export function sanitizeTaskId(taskId: string): string {
  return taskId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "task";
}
