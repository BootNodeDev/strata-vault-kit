# Verification summary

What was verified on the final contracts before the mainnet reference
deployment, how, with what result, and what was not verified. This page is an
index: each row links to the document that holds the tests, findings or steps,
so nothing here is a second copy.

The review used self-service tools and the team's own tests. It is not an
independent audit.

## What was verified and how

| What | How | Where |
| --- | --- | --- |
| Threats to the oracle, the roles and the redemption paths | Each threat is mapped to the tests that check its control | [Threat-to-test matrix](./THREAT_MODEL.md#threat-to-test-matrix) |
| The kit-spec invariants | Each invariant is mapped to its tests, property tests included | [Kit-spec invariants](./TESTING.md#kit-spec-invariants) |
| Storage and TTL, authorization, ledger time, events and calls between contracts | Contract tests against the in-memory Soroban `Env` | [Testing](./TESTING.md) |
| The end-to-end scenarios under different settings | CI deploys to a local network and runs them under three configurations | [Configuration matrix](./TESTING.md#configuration-matrix) |
| Known vulnerability patterns and pricing rules | Scout, Almanax, the Soroban Security Portal check and Certora Sunbeam on the final code, every finding triaged by hand | [Security scan](./SECURITY_SCAN.md) |
| The code on mainnet | Each deployed contract was fetched and matched against the deploy record by SHA-256 and size | [Mainnet (reference deployment)](../README.md#mainnet-reference-deployment) |
| The docs | An engineer outside the team deployed to testnet from the docs and ran the investor flows | [External testnet deploy](./evidence/external-testnet-deploy/README.md) |

## Results

- No critical, high or medium finding from any tool is open
  ([Result](./SECURITY_SCAN.md#result)).
- The three bugs the Tranche 2 sweep found or confirmed are fixed.
- Certora proved the rules it could decide. Many of its rules gave no result,
  and no result is not a pass.
- CI runs the suite in the public
  [Build Project and Run Tests](https://github.com/BootNodeDev/strata-vault-kit/actions/workflows/build.yml)
  workflow.

## Remediation report

The [Remediation plan](./SECURITY_SCAN.md#remediation-plan) in the security
scan is the remediation report. It lists each item with its severity, the fix,
who owns it, the issue that tracks it and the pull request that closed it.

## What is not verified

- No independent audit has reviewed the code.
- The scan does not cover the web app, the deployment scripts and settings, or
  the OpenZeppelin libraries ([Scope](./SECURITY_SCAN.md#scope)).
- The threats with no test yet are listed in the threat model
  ([What has no test yet](./THREAT_MODEL.md#what-has-no-test-yet)).
- The rules Certora could not decide, and the rules not yet written for the
  identity stack and the SEP-40 feed.
- One low-severity item is open: after a cleared report, a jump beyond the
  caps can land before one cooldown
  ([#525](https://github.com/BootNodeDev/strata-vault-kit/issues/525)).
