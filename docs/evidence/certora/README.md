Certora Sunbeam run on the final code
=====================================

Date: 3 and 4 December 2026. Code: commit `81632ae`. Results and triage are in
`docs/SECURITY_SCAN.md`, "Certora Sunbeam".

Files
-----

- `nav-oracle.patch`, `async-vault.patch`, `share-token.patch`: the rules, the
  `.conf` files and the mocks for each contract, as `git diff` on `81632ae`.
  Contract code changes sit behind `feature = "certora"` and keep the original
  code under `not(feature = "certora")`.
- `stellar-tokens-certora.patch`: mocks added to `stellar-tokens` 0.8.0 for the
  share token's rules.
- `cvlr-soroban-sdk28.patch`: the one change to Certora's specification
  library, raising its `soroban-sdk` requirement from 26.1.0 to `=28.0.0`.
- `within_caps_check.rs`: the native comparison of `within_caps` with the
  deviation rule's formula on 20 million inputs (`rustc -O --edition 2021 within_caps_check.rs
  && ./within_caps_check` prints `bad=0`).

Each contract patch goes on its own checkout of `81632ae`, for prover runs
only: `async-vault.patch` and `share-token.patch` both edit the workspace
`Cargo.toml`, and `share-token.patch` points every crate's `stellar-tokens` at
the vendored copy.

Setup
-----

    brew install openjdk@21 wabt just rustfilt
    uv venv ~/.venvs/certora --python 3.13
    uv pip install --python ~/.venvs/certora/bin/python certora-cli   # 8.20.3
    export CERTORAKEY=<key>

From the root of the checkout:

    git apply docs/evidence/certora/<contract>.patch
    git clone https://github.com/Certora/cvlr-soroban certora/vendor/cvlr-soroban
    git -C certora/vendor/cvlr-soroban checkout f0d4118
    git -C certora/vendor/cvlr-soroban apply ../../../docs/evidence/certora/cvlr-soroban-sdk28.patch

For the share token, also copy `stellar-tokens` 0.8.0 from the cargo registry
to `certora/vendor/stellar-tokens` and apply
`git apply --directory=certora/vendor/stellar-tokens docs/evidence/certora/stellar-tokens-certora.patch`.

Build and run
-------------

The prover matches its SDK models by legacy symbol names, so the Wasm keeps its
symbols:

    SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 \
    CARGO_PROFILE_RELEASE_STRIP=none RUSTC_BOOTSTRAP=1 \
    RUSTFLAGS="-Zunstable-options -Csymbol-mangling-version=legacy" \
    cargo build --release --target wasm32v1-none -p <crate> --features certora

`wasm-objdump -h` on the result must list a `name` section. The vault and the
share token build through their `certora/certora_build.py`. The oracle's confs
read `target/certora/wasm32v1-none/release/nav_oracle.wasm`, so build it with
`--target-dir target/certora` and run its jobs from the repository root:

    certoraSorobanProver <conf>

All confs use `rule_sanity "advanced"` and `optimistic_loop false`. The oracle's
use `-depth 5`, `smt_timeout 600` and `-dontStopAtFirstSplitTimeout`; the
vault's and the share token's use `-depth 10 -splitParallel true
-mediumTimeout 20` and `smt_timeout 900`.

Jobs
----

Each at `https://prover.certora.com/output/2974651/<id>`.

| Contract | Conf | Job |
| --- | --- | --- |
| nav-oracle | `pr518-guards.conf` | `0ae1a3f94adc4f2b96e2dceb5e0ed85f` |
| nav-oracle | `pr518-guards-rerun.conf` | `770492ece4704d5f955b69f0142674c7` |
| nav-oracle | `pr518-state.conf` | `417001fccfe14a8cb53b051ce4a80fe8` |
| nav-oracle | `pr518-probes.conf` | `7ca18f76f6ed4ad1ba35075426884b96` |
| nav-oracle | `pr518-deviation-long.conf` (timed out) | `c8c2ce11a7b34c07a275cac559310768` |
| nav-oracle | `pr518-deviation-split.conf` | `c5318359e3eb4f0aae15ee4dda2a62d0` |
| nav-oracle | `pr518-deviation-summary.conf` | `cc2caae20ec249cbad9c3606df3cf6d1` |
| nav-oracle | `pr518-deviation-sign.conf` | `8b148c6b45eb4c80ab74188d81feb000` |
| async-vault | `pricing_pure.conf` | `92aefc715fcf4bdd9fcfe0d6ae3291f1` |
| async-vault | `issue434_core.conf`, `free_reserve.conf` | `15dd4efaaa8746bc9423ec96f0e411e1` |
| share-token | `reach.conf` | `3ba82a5fb65f4ffc823afc82dc34517d` |
| share-token | `final.conf` | `881d504380554a3b98d0b6892b328f62` |
