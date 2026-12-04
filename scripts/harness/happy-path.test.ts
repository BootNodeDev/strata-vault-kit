import { beforeAll, describe, expect, it } from "vitest"

import { pay, trustline } from "./lib/accounts.js"
import { assetsFor, price, sharesFor, units } from "./lib/amounts.js"
import {
	connect,
	identityRegistry,
	oracle,
	send,
	sep40Feed,
	shareToken,
	usdcBalance,
	vault,
	type Connected,
} from "./lib/clients.js"
import { settingsOf, settingsOnChain } from "./lib/configuration-chain.js"
import { FAILING_MODULE } from "./lib/configuration.js"
import { waitForNotice } from "./lib/notice.js"
import { onboard, verified } from "./lib/onboard.js"
import {
	attest,
	climbHookTimeoutMs,
	freshFeed,
	moveNavTo,
	navInput,
	SAMPLE_PROOF_URI,
} from "./lib/oracle.js"
import { expectRefused, outcome } from "./lib/refused.js"
import { stellarAsset } from "./lib/sep40.js"

const c: Connected = connect("test:happy-path")
const config = c.configuration
const holders = [
	c.keys["holder-1"],
	c.keys["holder-2"],
	c.keys["holder-3"],
] as const
const [first, second, canceller] = holders
const { compliance, custodian, outsider, issuer, manager, treasury } = c.keys

let decimals = 7
const usdc = (whole: number) => units(whole, decimals)
const each = () => usdc(100)
const nav = price(2)

const reader = vault(c, outsider)
const vaultId = c.deployment.contracts.async_vault
const shares = async (who: string) =>
	(await shareToken(c, outsider).balance({ account: who })).result
const epochStatus = async (id: bigint) =>
	(await reader.get_epoch({ epoch_id: id })).result?.status.tag

beforeAll(
	async () => {
		decimals = (await shareToken(c, outsider).decimals()).result
		await moveNavTo(c, nav)
	},
	climbHookTimeoutMs(c.net, nav),
)

describe("setup", () => {
	it("the deploy applied the configuration", async () => {
		expect(await settingsOnChain(c)).toEqual(settingsOf(c, decimals))
	})

	it("each holder exists on the network", async () => {
		for (const holder of [...holders, custodian]) {
			await expect(
				c.server.getAccount(holder.publicKey()),
			).resolves.toBeDefined()
		}
	})

	it("establishes the trustline", async () => {
		for (const holder of [...holders, custodian]) {
			await trustline(c.net, c.server, holder, c.asset)
		}
		for (const holder of [...holders, custodian]) {
			expect(await usdcBalance(c, holder.publicKey())).toBe(0n)
		}
	})

	it("pays each holder test balance", async () => {
		for (const holder of holders) {
			await pay(c.net, c.server, issuer, holder.publicKey(), c.asset, "1000")
			expect(await usdcBalance(c, holder.publicKey())).toBe(usdc(1000))
		}
	})

	it("onboards each holder with a KYC claim", async () => {
		const registry = identityRegistry(c, outsider)
		for (const holder of holders) {
			const account = holder.publicKey()
			const identity = await onboard(c, holder)
			expect((await registry.identity_address({ account })).result).toBe(
				identity,
			)
			expect((await registry.stored_identity({ account })).result).toBe(
				identity,
			)
			expect(await verified(c, account)).toBe(true)
		}
	})
})

let subscriptionEpoch = 0n

describe("subscription", () => {
	let escrowBefore = 0n
	let freeBefore = 0n

	it.runIf(config.depositCap !== undefined)(
		"takes a deposit up to the cap and refuses one base unit more",
		async () => {
			await freshFeed(c, price(2))
			const cap = usdc(config.depositCap ?? 0)
			const deposited =
				(await usdcBalance(c, vaultId)) +
				(await reader.net_deployed()).result -
				(await reader.committed()).result
			const room = cap - deposited
			expect(room).toBeGreaterThan(0n)
			const v = vault(c, first)
			const holder = first.publicKey()
			expectRefused(
				await v.request_deposit({ holder, amount: room + 1n }),
				v,
				"DepositCapExceeded",
			)
			const epoch = await send(v.request_deposit({ holder, amount: room }))
			// Cancelled, so the scenario below starts from the same escrow.
			expect(await send(v.cancel_deposit({ holder, epoch_id: epoch }))).toBe(
				room,
			)
		},
	)

	it("two holders subscribe in the same epoch and see their escrow", async () => {
		await freshFeed(c, price(2))
		subscriptionEpoch = (await reader.current_epoch()).result
		escrowBefore = (await reader.cancellable_escrow()).result
		freeBefore = (await reader.free_reserve()).result
		for (const holder of [first, second]) {
			const epoch = await send(
				vault(c, holder).request_deposit({
					holder: holder.publicKey(),
					amount: each(),
				}),
			)
			expect(epoch).toBe(subscriptionEpoch)
			const request = (
				await reader.get_deposit_request({
					epoch_id: subscriptionEpoch,
					holder: holder.publicKey(),
				})
			).result
			expect(request?.amount).toBe(each())
		}
	})

	it("cancellable escrow is their sum and the free reserve excludes it", async () => {
		expect((await reader.cancellable_escrow()).result).toBe(
			escrowBefore + each() * 2n,
		)
		expect((await reader.free_reserve()).result).toBe(freeBefore)
	})

	it("refuses to cancel in an epoch that does not exist", async () => {
		const v = vault(c, first)
		expectRefused(
			await v.cancel_deposit({
				holder: first.publicKey(),
				epoch_id: subscriptionEpoch + 1000n,
			}),
			v,
			"EpochNotFound",
		)
	})

	it("a third holder cancels while the epoch is open and the asset returns", async () => {
		const before = await usdcBalance(c, canceller.publicKey())
		const v = vault(c, canceller)
		await send(
			v.request_deposit({ holder: canceller.publicKey(), amount: each() }),
		)
		expect(await usdcBalance(c, canceller.publicKey())).toBe(before - each())
		const returned = await send(
			v.cancel_deposit({
				holder: canceller.publicKey(),
				epoch_id: subscriptionEpoch,
			}),
		)
		expect(returned).toBe(each())
		expect(await usdcBalance(c, canceller.publicKey())).toBe(before)
		expect((await reader.cancellable_escrow()).result).toBe(
			escrowBefore + each() * 2n,
		)
	})
})

let redemptionEpoch = 0n
const redeemed = new Map<string, bigint>()

describe("pricing", () => {
	let escrowBefore = 0n
	let freeBefore = 0n

	it("an account with no role cannot seal the epoch yet", async () => {
		const v = vault(c, outsider)
		expectRefused(
			await v.close_epoch({ caller: outsider.publicKey() }),
			v,
			config.minEpochDuration ? "MinEpochDurationNotElapsed" : "Unauthorized",
		)
	})

	it("the manager closes the epoch", async () => {
		escrowBefore = (await reader.cancellable_escrow()).result
		freeBefore = (await reader.free_reserve()).result
		const closed = await send(
			vault(c, manager).close_epoch({ caller: manager.publicKey() }),
		)
		expect(closed).toBe(subscriptionEpoch)
		expect(await epochStatus(subscriptionEpoch)).toBe("Pending")
		expect((await reader.current_epoch()).result).toBe(subscriptionEpoch + 1n)
	})

	it("the attester publishes a report", async () => {
		await attest(c, nav)
		const latest = (await oracle(c, outsider).latest()).result
		expect(latest.nav_per_share).toBe(nav)
		expect(latest.expires_at - latest.accepted_at).toBe(
			BigInt(c.net.oracle.freshness_duration),
		)
		expect(latest.proof_hash).toEqual(navInput(nav).proof_hash)
		expect(latest.proof_uri).toBe(SAMPLE_PROOF_URI)
	})

	it("the SEP-40 feed quotes the share at the attested NAV", async () => {
		const feed = sep40Feed(c, outsider)
		expect((await feed.decimals()).result).toBe(14)
		const quote = (
			await feed.lastprice({
				asset: stellarAsset(c.deployment.contracts.share_token),
			})
		).result
		expect(quote?.price).toBe(nav)
	})

	it("an account with no role prices the epoch", async () => {
		await waitForNotice(c, reader, subscriptionEpoch)
		const priced = await send(
			vault(c, outsider).fulfill_epoch({ epoch_id: subscriptionEpoch }),
		)
		expect(priced).toBe(nav)
		const info = (await reader.get_epoch({ epoch_id: subscriptionEpoch }))
			.result
		expect(info?.status.tag).toBe("Fulfilled")
		expect(info?.share_price).toBe(nav)
	})

	it("pricing releases the escrow into the free reserve", async () => {
		expect((await reader.cancellable_escrow()).result).toBe(
			escrowBefore - each() * 2n,
		)
		expect((await reader.free_reserve()).result).toBe(freeBefore + each() * 2n)
	})

	it("each holder claims and the shares sum to the epoch total", async () => {
		let minted = 0n
		for (const holder of [first, second]) {
			const before = await shares(holder.publicKey())
			const got = await send(
				vault(c, holder).claim_deposit({
					holder: holder.publicKey(),
					epoch_id: subscriptionEpoch,
				}),
			)
			expect(got).toBe(sharesFor(each(), nav))
			expect(await shares(holder.publicKey())).toBe(before + got)
			minted += got
		}
		expect(minted).toBe(sharesFor(each() * 2n, nav))
	})

	it("refuses a second claim on the same epoch", async () => {
		const v = vault(c, first)
		expectRefused(
			await v.claim_deposit({
				holder: first.publicKey(),
				epoch_id: subscriptionEpoch,
			}),
			v,
			"AlreadyClaimed",
		)
	})
})

describe("compliance", () => {
	it("freezes a holder, whose transfer is refused, then unfreezes them", async () => {
		const token = shareToken(c, compliance)
		const freeze = (frozen: boolean) =>
			send(
				token.set_address_frozen({
					user_address: first.publicKey(),
					freeze: frozen,
					operator: compliance.publicKey(),
				}),
			)

		await freeze(true)
		expect(
			(await token.is_frozen({ user_address: first.publicKey() })).result,
		).toBe(true)
		const held = shareToken(c, first)
		// The token checks its pause before a freeze.
		expectRefused(
			await held.transfer({
				from: first.publicKey(),
				to: second.publicKey(),
				amount: 1n,
			}),
			held,
			config.transfers === "paused" ? "EnforcedPause" : "AddressFrozen",
		)

		await freeze(false)
		expect(
			(await token.is_frozen({ user_address: first.publicKey() })).result,
		).toBe(false)
	})

	it("a transfer between two verified holders follows the transfer mode", async () => {
		const held = shareToken(c, first)
		const before = await shares(second.publicKey())
		const tx = await held.transfer({
			from: first.publicKey(),
			to: second.publicKey(),
			amount: 1n,
		})
		if (config.transfers === "paused") {
			expectRefused(tx, held, "EnforcedPause")
		} else if (config.failingModule) {
			expect(outcome(tx, held)).toMatch(FAILING_MODULE)
		} else {
			await send(Promise.resolve(tx))
		}
		const moved = config.transfers === "open" && !config.failingModule
		expect(await shares(second.publicKey())).toBe(before + (moved ? 1n : 0n))
	})
})

describe("redemption", () => {
	it("both holders redeem in the same epoch and the shares move into the vault", async () => {
		redemptionEpoch = (await reader.current_epoch()).result
		const vaultBefore = await shares(vaultId)
		for (const holder of [first, second]) {
			const held = await shares(holder.publicKey())
			const epoch = await send(
				vault(c, holder).request_redeem({
					holder: holder.publicKey(),
					shares: held,
				}),
			)
			expect(epoch).toBe(redemptionEpoch)
			expect(await shares(holder.publicKey())).toBe(0n)
			redeemed.set(holder.publicKey(), held)
		}
		const total = [...redeemed.values()].reduce((a, b) => a + b, 0n)
		expect(await shares(vaultId)).toBe(vaultBefore + total)
	})

	it("refuses a second exit request in one epoch", async () => {
		const v = vault(c, first)
		expectRefused(
			await v.request_redeem({ holder: first.publicKey(), shares: 1n }),
			v,
			"RequestOutstanding",
		)
	})

	it("refuses to pay a claim before the epoch is priced", async () => {
		const v = vault(c, first)
		expectRefused(
			await v.claim_redeem({
				holder: first.publicKey(),
				epoch_id: redemptionEpoch,
			}),
			v,
			"EpochNotFulfilled",
		)
	})
})

describe("treasury", () => {
	const deployed = () => usdc(150)
	let owed = 0n

	it("the deploy set the custodian before setup closed", async () => {
		expect((await reader.custodian()).result).toBe(custodian.publicKey())
		expect((await reader.setup_open()).result).toBe(false)
	})

	it("the treasury deploys part of the reserve and the free reserve falls by exactly that amount", async () => {
		const freeBefore = (await reader.free_reserve()).result
		const custodianBefore = await usdcBalance(c, custodian.publicKey())
		await send(
			vault(c, treasury).deploy_to_custodian({
				caller: treasury.publicKey(),
				assets: deployed(),
			}),
		)
		expect((await reader.free_reserve()).result).toBe(freeBefore - deployed())
		expect(await usdcBalance(c, custodian.publicKey())).toBe(
			custodianBefore + deployed(),
		)
	})

	it("the exits are priced while the reserve is deployed", async () => {
		await send(vault(c, manager).close_epoch({ caller: manager.publicKey() }))
		await attest(c, nav)
		await waitForNotice(c, reader, redemptionEpoch)
		await send(vault(c, outsider).fulfill_epoch({ epoch_id: redemptionEpoch }))
		expect(await epochStatus(redemptionEpoch)).toBe("Fulfilled")
		const total = [...redeemed.values()].reduce((a, b) => a + b, 0n)
		owed = assetsFor(total, nav)
		expect((await reader.committed()).result).toBe(owed)
	})

	it("a claim the vault cannot cover is refused and uncovered reports the gap", async () => {
		const v = vault(c, first)
		expectRefused(
			await v.claim_redeem({
				holder: first.publicKey(),
				epoch_id: redemptionEpoch,
			}),
			v,
			"ClaimNotCovered",
		)
		const liquid = (await reader.liquid_reserve()).result
		expect((await reader.uncovered()).result).toBe(owed - liquid)
		expect((await reader.uncovered()).result).toBeGreaterThan(0n)
	})

	it("refuses to deploy while anything is uncovered", async () => {
		const v = vault(c, treasury)
		expectRefused(
			await v.deploy_to_custodian({ caller: treasury.publicKey(), assets: 1n }),
			v,
			"ReserveCommittedToExits",
		)
	})

	it("fund returns the capital and the refused claims then pay", async () => {
		await send(
			vault(c, custodian).fund({
				caller: custodian.publicKey(),
				assets: deployed(),
			}),
		)
		expect((await reader.uncovered()).result).toBe(0n)
		for (const holder of [first, second]) {
			const before = await usdcBalance(c, holder.publicKey())
			const paid = await send(
				vault(c, holder).claim_redeem({
					holder: holder.publicKey(),
					epoch_id: redemptionEpoch,
				}),
			)
			expect(paid).toBe(assetsFor(redeemed.get(holder.publicKey()) ?? 0n, nav))
			expect(await usdcBalance(c, holder.publicKey())).toBe(before + paid)
		}
		expect((await reader.committed()).result).toBe(0n)
	})
})
