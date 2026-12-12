import type { Sql } from "@medveris/db";
import { checkpointAnchorDigest, ledgerAnchorClientFor } from "../../api/src/integrations/ledger-anchoring.js";
import type { AppConfig } from "../../api/src/config.js";

export async function anchorPendingCheckpoints(sql: Sql, config: AppConfig, limit = 20): Promise<{ submitted: number; failed: number; skipped: number }> {
  const mode = config.modes.ledgerAnchoring ?? "off";
  if (mode === "off") return { submitted: 0, failed: 0, skipped: 0 };
  const rows = await sql`
    select c.id, c.tenant_id, c.batch_number, c.merkle_root, c.signature
      from integrity_checkpoints c
      left join ledger_anchor_receipts r on r.checkpoint_id = c.id and r.provider in ('local-sandbox','opentimestamps')
     where c.ledger_state in ('not-requested','failed')
       and r.id is null
     order by c.created_at asc
     limit ${limit}
  `;
  if (!rows.length) return { submitted: 0, failed: 0, skipped: 0 };
  const client = ledgerAnchorClientFor(config);
  let submitted = 0; let failed = 0; const skipped = 0;
  for (const row of rows) {
    const digest = checkpointAnchorDigest({
      tenantId: String(row.tenantId), checkpointId: String(row.id), merkleRoot: String(row.merkleRoot), signature: String(row.signature), batchNumber: Number(row.batchNumber),
    });
    try {
      const receipt = await client.submit({ digest, checkpointId: String(row.id), tenantId: String(row.tenantId) });
      await sql.begin(async (tx) => {
        await tx`
          insert into ledger_anchor_receipts (id, checkpoint_id, tenant_id, provider, status, digest, receipt, external_reference, network, submitted_at, confirmed_at, last_error, attempts, updated_at)
          values (${crypto.randomUUID()}, ${row.id}, ${row.tenantId}, ${receipt.provider}, ${receipt.status}, ${digest}, ${receipt.receipt}, ${receipt.externalReference}, ${receipt.network},
            ${receipt.status === 'submitted' || receipt.status === 'confirmed' ? new Date() : null},
            ${receipt.status === 'confirmed' ? new Date() : null}, ${receipt.status === 'failed' ? receipt.detail : null}, 1, now())
          on conflict (checkpoint_id, provider) do update
            set status = excluded.status, digest = excluded.digest, receipt = excluded.receipt, external_reference = excluded.external_reference,
                network = excluded.network, submitted_at = coalesce(ledger_anchor_receipts.submitted_at, excluded.submitted_at),
                confirmed_at = coalesce(ledger_anchor_receipts.confirmed_at, excluded.confirmed_at), last_error = excluded.last_error,
                attempts = ledger_anchor_receipts.attempts + 1, updated_at = now()
        `;
        await tx`
          insert into ledger_anchors (id, checkpoint_id, adapter, state, transaction_ref, network, confirmation_detail, confirmed_at)
          values (${crypto.randomUUID()}, ${row.id}, ${receipt.provider}, ${receipt.status === 'confirmed' ? 'confirmed' : receipt.status === 'submitted' ? 'submitted' : 'failed'},
            ${receipt.externalReference}, ${receipt.network}, ${receipt.detail}, ${receipt.status === 'confirmed' ? new Date() : null})
        `;
        await tx`
          update integrity_checkpoints
             set ledger_state = ${receipt.status === 'confirmed' ? 'confirmed' : receipt.status === 'submitted' ? 'submitted' : 'failed'}
           where id = ${row.id}
        `;
        await tx`
          insert into integration_exchanges (id, tenant_id, integration_id, capability, direction, status, idempotency_key, external_reference, request_digest, response_summary, error, attempts, started_at, finished_at)
          values (${crypto.randomUUID()}, ${row.tenantId}, 'ledgerAnchoring', 'checkpoint-anchor', 'outbound', ${receipt.status === 'failed' ? 'failed' : receipt.status}, ${`ledger:${row.id}:${receipt.provider}`}, ${receipt.externalReference}, ${digest},
            ${tx.json({ provider: receipt.provider, network: receipt.network, detail: receipt.detail } as never)}, ${receipt.status === 'failed' ? receipt.detail : null}, 1, now(), now())
          on conflict (tenant_id, integration_id, capability, idempotency_key) where idempotency_key is not null do nothing
        `.catch(() => undefined);
      });
      if (receipt.status === 'failed') failed++; else submitted++;
    } catch {
      failed++;
      await sql`update integrity_checkpoints set ledger_state = 'failed' where id = ${row.id}`.catch(() => undefined);
    }
  }
  return { submitted, failed, skipped };
}
