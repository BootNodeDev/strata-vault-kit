Almanax scan of the final code
==============================

Scan `aa75cd29-a77b-4644-a95f-b96ef86de54a` on https://app.almanax.ai, of
`BootNodeDev/strata-vault-kit` at `81632ae`, run on 3 December 2026 at 12:29
(UTC-3) and exported at 12:38. Almanax is an online service with no CLI; its
export is a PDF of the findings page, summarised below. Our triage is in
`docs/SECURITY_SCAN.md`, "Almanax".

11 findings: 0 critical, 2 high, 5 medium, 4 low, 0 informational.

| Id | Severity | Category | Title | File | Almanax's own triage |
| --- | --- | --- | --- | --- | --- |
| H1 | High | Contract Lifecycle & State | Constructor may allow admin reinitialization takeover | `contracts/compliance/src/lib.rs` | True positive |
| H2 | High | Contract Lifecycle & State | Constructor callable post-deploy to reset admin | `contracts/nav-oracle/src/lib.rs` | False positive |
| M1 | Medium | Resource Management | Epoch records grow unbounded via repeated closes | `contracts/async-vault/src/epoch.rs` | False positive |
| M2 | Medium | Arithmetic and Financial Logic | Zero-asset redemption can burn user shares | `contracts/async-vault/src/redeem.rs` | False positive |
| M3 | Medium | Cross-Contract Calls | External compliance contract bypasses vault-binding checks | `contracts/share-token/src/guards.rs` | False positive |
| M4 | Medium | Contract Lifecycle & State | Custodian change bypasses direct-change guard | `contracts/async-vault/src/treasury.rs` | False positive |
| M5 | Medium | Arithmetic and Financial Logic | Rounding makes some distributed assets unclaimable | `contracts/async-vault/src/wind_down.rs` | False positive |
| L1 | Low | Business Logic | Price extraction fails for current NavReport encoding | `contracts/nav-oracle/src/state.rs` | True positive |
| L2 | Low | Arithmetic and Financial Logic | Unchecked reserve subtraction can go negative | `contracts/async-vault/src/treasury.rs` | False positive |
| L3 | Low | Contract Lifecycle & State | Delay can be zero under short_wind_down feature | `contracts/async-vault/src/wind_down.rs` | False positive |
| L4 | Low | Arithmetic and Financial Logic | Refunded claims leave epoch deposit total inflated | `contracts/async-vault/src/deposit.rs` | False positive |

The ids are ours, by severity in the order Almanax lists them.
