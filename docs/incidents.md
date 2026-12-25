# Tezroq incident response

Run `cd ops/monitoring && promtool test rules alerts.test.yml`. The first five minutes stay at the limits. At minute six all seven alerts must fire with the indicated severity and runbook link.

Before enabling alerts.yml in Prometheus, verify every input is present and fresh, including zero gauges when healthy. Missing series can suppress alerts. Check scrape health independently. Use one environment per evaluation and only bounded operational labels. Exporters and notification routing are external. Route warnings to on-call and page critical incidents immediately without grouping delay. Rules evaluate every 15 seconds with no hold period.

Record UTC onset, affected component, release and aggregate counts. Never include customer data, request bodies, phone numbers, file URLs, cookies, tokens or initData. Assign an incident lead for critical alerts. Confirm fresh samples and successful reconciliation before closing. Record mitigation and recovery times.

## API

Supply cumulative tezroq_http_requests_total by three-digit status. Above 1% 5xx over five minutes, check readiness, p95/p99, pool saturation, deadlocks and recent releases. Shift traffic away from failing replicas. Roll back a correlated release after checking schema compatibility. Confirm normal traffic and at most 1% errors over a full window.

## Outbox

Use tezroq_oldest_pending_seconds from the oldest outbox.created_at with dispatched_at IS NULL, zero if empty. Above 120 seconds inspect worker health, River enqueue failures and database locks. Restore connectivity and resume the dispatcher. Verify inbox deduplication and falling queue depth before closing. Never mark pending rows dispatched manually.

## Disk

Supply tezroq_disk_used_ratio per volume as a fraction. Above 80% check growth, WAL archival and backup age. Expand capacity or rotate disposable logs. Preserve WAL and backups. Verify usage stays below 80% and archiving advances.

## Stock

Supply tezroq_stock_discrepancies as the count of failing balances. Within each authorized store scope use a consistent snapshot and compare physical and reserved amounts with movements.

```sql
SELECT count(*) AS tezroq_stock_discrepancies
FROM tezroq.stock_balances b
LEFT JOIN (
  SELECT organization_id, store_id, warehouse_id, variant_id,
         sum(hand_delta) AS physical, sum(reserved_delta) AS held
  FROM tezroq.stock_movements
  GROUP BY organization_id, store_id, warehouse_id, variant_id
) m USING (organization_id, store_id, warehouse_id, variant_id)
WHERE b.on_hand < b.reserved OR b.reserved < 0
   OR b.on_hand <> coalesce(m.physical, 0)
   OR b.reserved <> coalesce(m.held, 0);
```

On any mismatch pause affected reservations and handovers. Check expired holds, transfers and duplicate operations. Reconcile against physical counts through approved inventory adjustments. Verify zero discrepancies and active reservation totals before reopening.

## Journal

Supply tezroq_journal_discrepancies as unresolved reconciliation failures. Include current payment and refund checks as well as worker report_alerts() findings for yesterday. Page on the first finding. Pause affected financial workers and outbound messages. Compare provider records, idempotency keys and journal totals by store, day and currency. Use audited compensating entries only. Verify zero differences and no duplicates before resuming.

## Tenant

Supply tezroq_tenant_violations as the unresolved isolation violation count. On the first confirmed cross-store disclosure isolate the route or worker and page security. Preserve access-controlled evidence, check organization and store context, RLS and cache keys. Invalidate affected sessions and caches. Require passing cross-store regression tests and security approval before restoring access.

## Plan

The value of tezroq_plan_discrepancies comes from tezroq.plan_health(). It counts the corrections of the order limit without an order, and the stores without the Free plan. Connect as tezroq_migrate and find the records.

```sql
SELECT e.organization_id, e.store_id, e.id
FROM tezroq.plan_usage_events e
WHERE e.kind = 'reversal' AND NOT EXISTS (
  SELECT FROM tezroq.order_history h
  WHERE h.organization_id = e.organization_id AND h.store_id = e.store_id
    AND h.order_id = e.source_id AND h.version = 1
    AND tezroq.plan_month(h.created_at) = e.period);
```

If a store has no Free plan, run SELECT * FROM tezroq.backfill_free_plans(true). A second run adds nothing. Do not delete a plan record, because the history is permanent. Verify that the value is zero before you close the incident.
