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

The code is pre-release and runs on testnet only. It has not been audited by an
independent firm.

The team ran the self-service security tools Stellar lists for developers on
five of the contracts and three of the crates, on an earlier commit than the
current code.
Every finding was checked by hand. This is not an independent audit. The
[security scan](./docs/SECURITY_SCAN.md) names each tool, the commit each one
ran on and how each finding was triaged. It does not cover the dApp or the
deploy harness.

A reference deployment on mainnet is planned. It will have a low deposit cap,
and its only investors will be the team's own accounts. It does not exist yet.

## Known limits

The [threat model](./docs/THREAT_MODEL.md#known-limits) lists the known limits
of the design. Read them before you report.

## Reporting a vulnerability

Report a vulnerability privately through GitHub: open this repository's
**Security** tab and click **Report a vulnerability**. The report is not
public.

Do not open a public issue for a vulnerability.
