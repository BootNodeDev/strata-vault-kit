# External mainnet consumer

Made by [Roberson C. Dresch](https://github.com/rcostadresch) at
[The Aha Company](https://theaha.co) on 14 December 2026.

A contract deployed outside the Strata team read the vault's share price through
the mainnet SEP-40 feed of the
[Tranche 3 deployment](https://github.com/BootNodeDev/strata-vault-kit/releases/tag/tranche3).
Only the consumer was deployed.

The consumer is a fork of the oracle code in PaltaLabs' DeFindex RWA strategy,
which prices tokenized treasuries through SEP-40, cut down to a standalone
contract called
[`defindex-oracle-reader`](https://github.com/rcostadresch/defindex-oracle-reader).
It also shows how an existing Stellar protocol could plug in Strata's feed.

## Deployed addresses

| Contract                 | Address                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defindex-oracle-reader` | [`CBIQY2JZ336276M5UARLTWROC2UGIVAMCZW23KRLY2HMN7W2GDEUSTR2`](https://stellar.expert/explorer/public/contract/CBIQY2JZ336276M5UARLTWROC2UGIVAMCZW23KRLY2HMN7W2GDEUSTR2) |

It reads Strata's `sep40_feed` for the `share_token`, and was deployed from
[`GBCRK7EL6VNDNNHEM4DKSIPU2J7Z2TAYSN5Q3LLQNGBXO4HKYVIRFQDV`](https://stellar.expert/explorer/public/account/GBCRK7EL6VNDNNHEM4DKSIPU2J7Z2TAYSN5Q3LLQNGBXO4HKYVIRFQDV).

## Transactions

The consumer was rehearsed on testnet first. On mainnet it read a share price of
1.05.

| What                                        | Transaction                                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The consumer's code is uploaded             | [`e7337dec…7127`](https://stellar.expert/explorer/public/tx/e7337dec533e457bf3022bb5a1ba8ede9a639c17dac8f3d00a39447981597127) |
| The consumer is deployed with Strata's feed | [`30104589…ac03`](https://stellar.expert/explorer/public/tx/3010458911f82bddc285f385ebff8a856bb7cd21fff1f3fb258344cb206aac03) |
| The consumer reads the share price          | [`faefbf50…5a94`](https://stellar.expert/explorer/public/tx/faefbf50e341517af0a427448cebe291ffc79c3a1f576a13fdea29d69c9f5a94) |
