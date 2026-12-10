# Security Policy

## Scope

In scope:

- The contracts in `contracts/` and the crates in `crates/`.
- The dApp in `app/` and `app-lib/`.
- The deploy harness in `scripts/`.

Out of scope:

- Dependencies, such as OpenZeppelin's Stellar libraries, the Soroban SDK and
  npm packages. Report a bug in one of them to its own maintainers.
- The funds of the testnet deployment. Testnet assets have no value. A bug you
  find there is still in scope if it is in the code above.

## Status

The contracts run on Stellar mainnet as a reference deployment, and on testnet.
The mainnet deployment is for demonstration: it takes no outside investor
funds, and its only investors are the team's own accounts. The
[README](./README.md#mainnet-reference-deployment) lists its contracts.

The team ran the self-service security tools Stellar lists for developers on
the final contracts and shared crates: Scout, Almanax, the Soroban Security
Portal check and Certora Sunbeam. Every finding was checked by hand. This is a
tool sweep with a manual triage, not an independent audit. The
[security scan](./docs/SECURITY_SCAN.md) names each tool, the commit it ran on
and how each finding was triaged. It does not cover the dApp or the deploy
harness.

## Known limits

The [threat model](./docs/THREAT_MODEL.md#known-limits) lists the known limits
of the design. Read them before you report.

## Reporting a vulnerability

Report a vulnerability privately through GitHub: open this repository's
**Security** tab and click **Report a vulnerability**. The report is not
public.

Do not open a public issue for a vulnerability.
