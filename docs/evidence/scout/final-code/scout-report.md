

<style>
.markdown-body table {min-width: 100%;width: 100%;display: table;}
thead {min-width: 100%;width: 100%;}
th {min-width: 60%;width: 60%;}
th:last-child {min-width: 20%;width: 20%;}
th:first-child {min-width: 20%;width: 20%;}
</style>



# Scout Report - Scoutme - 2026-12-02

## Summary

| <span style="color:green">Crate</span> | <span style="color:green">Status</span> | <span style="color:green">Critical</span> | <span style="color:green">Medium</span> | <span style="color:green">Minor</span> | <span style="color:green">Enhancement</span> | 
| - | - | - | - | - | - | 
| allowlist_verifier | Analyzed | 0 | 0 | 0 | 1 | 
| async_vault | Analyzed | 5 | 1 | 1 | 5 | 
| claim_issuer | Analyzed | 0 | 0 | 0 | 1 | 
| claim_topics | Analyzed | 0 | 1 | 0 | 1 | 
| compliance | Analyzed | 0 | 1 | 0 | 1 | 
| identity_registry | Analyzed | 0 | 2 | 0 | 2 | 
| identity_verifier | Analyzed | 0 | 1 | 0 | 1 | 
| investor_identity | Analyzed | 0 | 0 | 0 | 1 | 
| nav_oracle | Analyzed | 0 | 1 | 0 | 1 | 
| sep40 | Analyzed | 0 | 0 | 0 | 1 | 
| sep40_consumer | Analyzed | 0 | 0 | 0 | 1 | 
| sep40_feed | Analyzed | 2 | 1 | 0 | 1 | 
| share_token | Analyzed | 0 | 1 | 0 | 1 | 
| strata_bindings | Analyzed | 0 | 0 | 0 | 2 | 
| strata_storage | Analyzed | 0 | 0 | 0 | 1 | 
| strata_timelock | Analyzed | 1 | 1 | 0 | 1 | 


Issues found:



- [Integer Overflow Or Underflow](#integer-overflow-or-underflow) (8 results) (Critical)

- [Soroban Version](#soroban-version) (22 results) (Enhancement)

- [Dos Unexpected Revert With Storage](#dos-unexpected-revert-with-storage) (9 results) (Medium)

- [Assert Violation](#assert-violation) (2 results) (Enhancement)



## Arithmetic



### Integer Overflow Or Underflow

**Impact:** Critical

**Issue:** Potential for integer arithmetic overflow/underflow. Consider checked, wrapping or saturating arithmetic.

**Description:** An overflow/underflow is typically caught and generates an error. When it is not caught, the operation will result in an inexact result which could lead to serious problems.

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/integer-overflow-or-underflow)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 6 | crates | [queue.rs:53:60 - 53:68](crates/strata-timelock/src/queue.rs) |
| 21 | contracts | [price.rs:14:40 - 14:71](contracts/sep40-feed/src/price.rs) |
| 22 | contracts | [price.rs:17:40 - 17:71](contracts/sep40-feed/src/price.rs) |
| 30 | contracts | [governance.rs:185:33 - 185:38](contracts/async-vault/src/governance.rs) |
| 32 | contracts | [lock_policy.rs:158:5 - 158:23](contracts/async-vault/src/lock_policy.rs) |
| 33 | contracts | [treasury.rs:25:5 - 25:43](contracts/async-vault/src/treasury.rs) |
| 34 | contracts | [treasury.rs:31:5 - 31:67](contracts/async-vault/src/treasury.rs) |
| 35 | contracts | [wind_down.rs:173:5 - 173:18](contracts/async-vault/src/wind_down.rs) |



## Best Practices



### Soroban Version

**Impact:** Enhancement

**Issue:** Use the latest version of Soroban

**Description:** Using a older version of Soroban can be dangerous, as it may have bugs or security issues. Use the latest version available.

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/soroban-version)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 1 | crates | [lib.rs:1:1 - 1:1](crates/strata-storage/src/lib.rs) |
| 2 | crates | [lib.rs:1:1 - 1:1](crates/sep40/src/lib.rs) |
| 3 | crates | [lib.rs:1:1 - 1:1](crates/strata-bindings/src/lib.rs) |
| 4 | crates | [lib.rs:1:1 - 1:1](crates/strata-timelock/src/lib.rs) |
| 7 | examples | [lib.rs:1:1 - 1:1](examples/sep40-consumer/src/lib.rs) |
| 8 | contracts | [lib.rs:1:1 - 1:1](contracts/investor-identity/src/lib.rs) |
| 9 | crates | [lib.rs:1:1 - 1:1](crates/allowlist-verifier/src/lib.rs) |
| 10 | contracts | [lib.rs:1:1 - 1:1](contracts/claim-issuer/src/lib.rs) |
| 11 | contracts | [lib.rs:1:1 - 1:1](contracts/compliance/src/lib.rs) |
| 13 | contracts | [lib.rs:1:1 - 1:1](contracts/identity-registry/src/lib.rs) |
| 17 | contracts | [lib.rs:1:1 - 1:1](contracts/claim-topics/src/lib.rs) |
| 19 | contracts | [lib.rs:1:1 - 1:1](contracts/sep40-feed/src/lib.rs) |
| 23 | contracts | [lib.rs:1:1 - 1:1](contracts/nav-oracle/src/lib.rs) |
| 25 | contracts | [lib.rs:1:1 - 1:1](contracts/identity-verifier/src/lib.rs) |
| 27 | contracts | [lib.rs:1:1 - 1:1](contracts/share-token/src/lib.rs) |
| 29 | contracts | [lib.rs:1:1 - 1:1](contracts/async-vault/src/lib.rs) |


### Avoid Vec Map Input

**Impact:** Medium

**Issue:** Avoid accepting soroban_sdk::Vec or Map parameters without validating their contents.

**Description:** Soroban Vec and Map<K, V> parameters arrive as raw Val values. Validate or normalize every element before storing or reusing them so a bad conversion does not halt contract execution.

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/avoid-vec-map-input)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 15 | contracts | [lib.rs:404:47 - 404:71](contracts/identity-registry/src/lib.rs) |


### Storage Change Events

**Impact:** Enhancement

**Issue:** Consider emiting an event when storage is modified

**Description:** Emiting an event when storage changes is a good practice to make the contracts more transparent and usable to its clients and observers

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/storage-change-events)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 16 | contracts | [lib.rs:478:5 - 478:67](contracts/identity-registry/src/lib.rs) |
| 37 | contracts | [lib.rs:916:5 - 916:75](contracts/async-vault/src/lib.rs) |
| 38 | contracts | [lib.rs:884:5 - 884:74](contracts/async-vault/src/lib.rs) |
| 39 | contracts | [lib.rs:951:5 - 951:74](contracts/async-vault/src/lib.rs) |
| 40 | contracts | [lib.rs:1031:5 - 1031:73](contracts/async-vault/src/lib.rs) |



## DoS



### Dos Unexpected Revert With Storage

**Impact:** Medium

**Issue:** This storage (vector or map) operation is called without access control

**Description:**  It occurs by preventing transactions by other users from being successfully executed forcing the blockchain state to revert to its original state.

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/dos-unexpected-revert-with-storage)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 5 | crates | [queue.rs:51:10 - 51:19](crates/strata-timelock/src/queue.rs) |
| 12 | contracts | [governance.rs:173:17 - 173:26](contracts/compliance/src/governance.rs) |
| 14 | contracts | [governance.rs:180:17 - 180:26](contracts/identity-registry/src/governance.rs) |
| 18 | contracts | [governance.rs:203:17 - 203:26](contracts/claim-topics/src/governance.rs) |
| 20 | contracts | [governance.rs:89:17 - 89:26](contracts/sep40-feed/src/governance.rs) |
| 24 | contracts | [governance.rs:162:17 - 162:26](contracts/nav-oracle/src/governance.rs) |
| 26 | contracts | [governance.rs:169:17 - 169:26](contracts/identity-verifier/src/governance.rs) |
| 28 | contracts | [governance.rs:174:17 - 174:26](contracts/share-token/src/governance.rs) |
| 31 | contracts | [governance.rs:334:17 - 334:26](contracts/async-vault/src/governance.rs) |



## Error Handling



### Assert Violation

**Impact:** Enhancement

**Issue:** Assert causes panic. Instead, return a proper error.

**Description:** Using assert! macro in production code can cause unexpected panics. This violates best practices for smart contract error handling.

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/rust/assert-violation)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 0 | crates | [errors.rs:54:9 - 57:10](crates/strata-bindings/src/errors.rs) |


### Unused Return Enum

**Impact:** Minor

**Issue:** If any of the variants (Ok/Err) is not used, the code could be simplified or it could imply a bug

**Description:** Soroban functions can return a Result enum with a custom error type. This is useful for the caller to know what went wrong when the message fails. The definition of the Result type enum consists of two variants: Ok and Err. If any of the variants is not used, the code could be simplified or it could imply a bug.    

[**Learn More**](https://coinfabrik.github.io/scout-audit/docs/detectors/soroban/unused-return-enum)

#### Findings

| ID  | Package | File Location |
| --- | ------- | ------------- |
| 36 | contracts | [lib.rs:1338:9 - 1338:33](contracts/async-vault/src/lib.rs) |


