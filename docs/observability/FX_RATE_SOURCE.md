# Subscription checkout FX rate source (USD/UGX)

**Correlation context:** checkout pricing errors return/support reference via `correlationId`; technical reasons are logged as structured `subscription_fx_rate` events (outcomes include `provider_fresh`, `provider_failed`, `provider_stale`, `provider_implausible`, `provider_disabled_by_operator`, `provider_unconfigured`, `cache_used`, `cache_stale`, `manual_fallback`, `manual_expired_or_stale`, `manual_missing`, `plan_local_price`, `unavailable`) with `correlationId` when available. Never log provider API keys. Failures are also written (redacted) to `subscription_fx_failures` for the platform operations UI.

## Variables

| Name | Kind | Default | Purpose / where |
|---|---|---|---|
| `FX_PROVIDER` | var/config | `auto` | `auto` uses OpenExchangeRates when `FX_API_KEY` is set and the keyless ExchangeRate-API endpoint otherwise. Also accepts `openexchangerates`, `exchangerate-api`, or `none`. Set in `.env` / Worker var. |
| `FX_API_KEY` | **secret** | unset | OpenExchangeRates key (`app_id`). `wrangler secret put FX_API_KEY --env <staging|production>`. Never logged/stored. |
| `FX_TIMEOUT_MS` | var/config | `8000` | Provider timeout (1000–30000ms), used with retries. |
| `FX_MAX_AGE_HOURS` | var/config | `24` | Max age (1–168h) for any usable rate (provider timestamp / cache / manual `set_at`). Older refused. Back-compat: if unset, `SUBSCRIPTION_FX_MAX_AGE_MINUTES/60` is accepted. |
| `FX_MAX_DEVIATION_PCT` | var/config | `25` | A provider rate that moves more than this percentage from the last accepted cached rate is treated as implausible: it is recorded as a failure and the cached/manual rate is used instead. |
| `SUBSCRIPTION_MIN_UGX` | var/config | `500` | Minimum UGX collection. |
| `SUBSCRIPTION_UGX_ROUNDING` | var/config | `up-100` | Rounding of the converted UGX amount: `up-1`, `up-100`, `up-1000`, `nearest-1`, `nearest-100`, `nearest-1000`. `up` never collects below the converted price. |
| `SUBSCRIPTION_PRODUCT_DESCRIPTION` | var/config | default text | Disclosed product name. |

## Sources & behavior
0. **Plan local price** (`subscription_plan_local_prices`): an active, in-window operator price for the selected plan, billing interval and currency wins over automatic conversion. It never rewrites the plan's USD list price.
1. **Provider fetch** (`FX_PROVIDER=openexchangerates` + `FX_API_KEY`, `exchangerate-api` keyless, or `auto`): fetch with timeout+retries, require freshness ≤ the configured cache validity, reject a rate that moves more than `FX_MAX_DEVIATION_PCT` from the last accepted cached rate (recorded as `provider_implausible`), then upsert the accepted rate into `subscription_fx_rates(base,quote,rate,provider,provider_timestamp,fetched_at)`.
2. **Cached provider rate**: used if fresh (≤ `subscription_pricing_settings.cache_validity_hours`, falling back to `FX_MAX_AGE_HOURS`).
3. **Manual DB rate fallback** (only if provider disabled/unset/failed/unusable): latest non-expired row in `subscription_fx_manual_rates(base,quote,rate,set_by,set_at,expires_at,note)` where `expires_at>now` and `set_at` within the cache validity window.
4. **None valid:** fail closed — no UGX price shown, no payment requested; plain user message includes support/correlation reference. No hardcoded fallback rate.

`subscription_pricing_settings.automatic_conversion_enabled` can disable provider fetches platform-wide; cached and manual rates remain eligible. The platform operator can change this, the cache validity period, local prices and fallback rates through the admin billing APIs/UI.

## Platform operator controls
- `GET /api/v1/platform/billing/pricing` — settings, cached rate, manual rates, plan local prices, recent FX failures and failed/indeterminate checkouts.
- `POST /api/v1/platform/billing/pricing/settings` — `{ automaticConversionEnabled, cacheValidityHours, note? }`.
- `POST /api/v1/platform/billing/pricing/fx/manual-rate` — `{ rate, expiresAt, note? }`.
- `POST /api/v1/platform/billing/plans/:id/local-price` — `{ billingInterval, currency: "UGX", localPriceUgx, effectiveFrom?, effectiveTo?, note? }`.
- `POST /api/v1/platform/billing/plans/:id/local-price/:priceId/deactivate` — retire the active local price.

## Quote lock & rounding
- `usdMinorToUgx(amountUsdMinor, ugxPerUsd, rounding)` (`packages/domain/src/subscription-interval.ts`) is the single rounding function. The default (`up-100`) rounds up to the nearest UGX 100; operators can choose `SUBSCRIPTION_UGX_ROUNDING` (`up-1`, `up-100`, `up-1000`, `nearest-1`, `nearest-100`, `nearest-1000`).
- The quoted UGX amount is computed on the server from the plan/interval and the resolved rate. The browser never sends an amount.
- Checkout stores `amount_ugx`, `fx_rate`, `fx_source`, `fx_provider_timestamp`, `fx_recorded_at`, `fx_rounding` on `subscription_checkouts` and charges the stored `amount_ugx`; later rate changes do not affect a locked checkout.
- A provider success is applied only when the provider-reported amount equals the stored `amount_ugx`; any mismatch or missing amount leaves the checkout unreconciled for an operator.

## Tax / VAT
The platform does not add a VAT or other tax line to subscription checkout. The disclosed UGX amount is the total collected for the period; no tax is calculated, stored or remitted by the checkout. Whether the customer's organisation must account for tax on the purchase is outside this flow. If a tax component is introduced later, it must be added to the server-side quote and stored on the checkout before collection so the disclosed and charged amounts remain equal.

## Manual rate (operator)
Prefer the operator API/UI above. A direct DB insert is still possible for break-glass recovery:
`insert into subscription_fx_manual_rates(id,base,quote,rate,set_by,set_at,expires_at,note) values (gen_random_uuid(),'USD','UGX',<rate>,<operator_user_uuid>,now(),now()+interval '12 hours','reason');`
Only usable while non-expired and within the cache validity window of `set_at`, and only as fallback.

## Migration
- `packages/db/migrations/136_subscription_fx_rates.sql` (additive: `subscription_fx_rates`, `subscription_fx_manual_rates`).
- `packages/db/migrations/156_subscription_pricing_controls.sql` (additive: `subscription_pricing_settings`, `subscription_plan_local_prices`, `subscription_fx_failures`; `subscription_checkouts.plan_id` and `pricing_source`; operator write access for manual rates).
