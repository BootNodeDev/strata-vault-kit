import { type Keypair } from "@stellar/stellar-sdk"

import { accountRow } from "./lib/account-table.js"
import { pay, trustline } from "./lib/accounts.js"
import { PRICE_DECIMALS, price, units } from "./lib/amounts.js"
import { trustlineBalance } from "./lib/balances.js"
import {
	connect,
	identityRegistry,
	oracle,
	send,
	shareToken,
	usdcBalance,
	vault,
	type Connected,
} from "./lib/clients.js"
import { waitForNotice } from "./lib/notice.js"
import { onboard } from "./lib/onboard.js"
import { freshFeed, moveNavTo } from "./lib/oracle.js"
import { seedStep } from "./lib/seed-plan.js"

function formatAmount(amount: bigint, decimals: number): string {
	const factor = 10n ** BigInt(decimals)
	const whole = amount / factor
	const fraction = amount % factor
	return `${whole}.${fraction.toString().padStart(decimals, "0").slice(0, 4)}`
}

function formatPrice(value: bigint): string {
	return `$${formatAmount(value, PRICE_DECIMALS)}`
}

async function hasTrustline(c: Connected, address: string): Promise<boolean> {
	return (await trustlineBalance(c.server, address, c.asset)) !== undefined
}

async function ensureTrustline(
	c: Connected,
	holder: Keypair,
	name: string,
): Promise<void> {
	const exists = await hasTrustline(c, holder.publicKey())
	if (!exists) {
		console.log(`  + establishing USDC trustline for ${name}...`)
		await trustline(c.net, c.server, holder, c.asset)
		console.log(`  ✓ established trustline for ${name}`)
	} else {
		console.log(`  • ${name} trustline verified`)
	}
}

async function ensureFunding(
	c: Connected,
	holder: Keypair,
	name: string,
	minUsdcWhole: number,
	topUpUsdcWhole: number,
	decimals: number,
): Promise<void> {
	const minBalance = units(minUsdcWhole, decimals)
	const current = await usdcBalance(c, holder.publicKey())
	if (current < minBalance) {
		console.log(
			`  + funding ${name} with ${topUpUsdcWhole} USDC (current: ${formatAmount(current, decimals)})...`,
		)
		await pay(
			c.net,
			c.server,
			c.keys.issuer,
			holder.publicKey(),
			c.asset,
			topUpUsdcWhole.toString(),
		)
		const updated = await usdcBalance(c, holder.publicKey())
		console.log(
			`  ✓ funded ${name}, new balance: ${formatAmount(updated, decimals)} USDC`,
		)
	} else {
		console.log(
			`  • ${name} has sufficient USDC: ${formatAmount(current, decimals)}`,
		)
	}
}

async function ensureOnboarded(
	c: Connected,
	holder: Keypair,
	name: string,
): Promise<void> {
	const account = holder.publicKey()
	const vetoed = (
		await identityRegistry(c, c.keys.outsider).is_vetoed({ account })
	).result
	if (vetoed) {
		throw new Error(
			`${name} is vetoed: compliance lifts the veto before it can onboard again`,
		)
	}
	const identity = await onboard(c, holder)
	console.log(`  ✓ ${name} onboarded with identity ${identity}`)
}

async function main(): Promise<void> {
	console.log("==================================================")
	console.log("       STRATA VAULT SEED SCRIPT (TESTNET)         ")
	console.log("==================================================\n")

	const c: Connected = connect("seed", "default")
	const {
		manager,
		treasury,
		custodian,
		outsider,
		"holder-1": holder1,
		"holder-2": holder2,
		"holder-3": holder3,
	} = c.keys

	const reader = vault(c, outsider)
	const tokenReader = shareToken(c, outsider)
	const decimals = (await tokenReader.decimals()).result
	const usdc = (whole: number) => units(whole, decimals)

	console.log(`Network: ${c.net.name} (${c.net.rpcUrl})`)
	console.log(`Vault Contract:       ${c.deployment.contracts.async_vault}`)
	console.log(`Share Token Contract: ${c.deployment.contracts.share_token}`)
	console.log(`NAV Oracle Contract:  ${c.deployment.contracts.nav_oracle}`)
	console.log(`Deposit Asset:        ${c.asset.code} (${c.asset.issuer})\n`)

	// 1. Ensure Custodian and Trustlines
	console.log("Step 1: Verifying accounts, trustlines, and onboarding...")
	for (const [name, key] of [
		["custodian", custodian],
		["holder-1", holder1],
		["holder-2", holder2],
		["holder-3", holder3],
	] as const) {
		await ensureTrustline(c, key, name)
	}

	for (const [name, key] of [
		["holder-1", holder1],
		["holder-2", holder2],
		["holder-3", holder3],
	] as const) {
		await ensureFunding(c, key, name, 10_000, 50_000, decimals)
		await ensureOnboarded(c, key, name)
	}

	const currentCustodian = (await reader.custodian()).result
	if (!currentCustodian) {
		throw new Error(
			"the vault has no custodian; the deploy sets it before setup closes",
		)
	}
	console.log(`  • vault custodian configured: ${currentCustodian}`)

	// 2. Lifecycle Seeding
	console.log("\nStep 2: Processing Vault Lifecycle...")
	let currentEpoch = (await reader.current_epoch()).result
	console.log(`Current epoch: ${currentEpoch}`)

	const open = currentEpoch
	const previous = open - 1n
	const subscribers = [
		{ name: "holder-1", key: holder1, whole: 5_000 },
		{ name: "holder-2", key: holder2, whole: 3_000 },
	] as const
	const requestsIn = async (epoch_id: bigint, holder: string) => {
		if (epoch_id < 1n) return { deposit: null, redeem: null }
		const [deposit, redeem] = await Promise.all([
			reader.get_deposit_request({ epoch_id, holder }),
			reader.get_redeem_request({ epoch_id, holder }),
		])
		return { deposit: deposit.result, redeem: redeem.result }
	}
	const positions = await Promise.all(
		subscribers.map(async ({ key }) => {
			const holder = key.publicKey()
			const [shares, inOpen, inPrevious] = await Promise.all([
				tokenReader.balance({ account: holder }),
				requestsIn(open, holder),
				requestsIn(previous, holder),
			])
			return {
				shares: shares.result,
				open: {
					deposit: Boolean(inOpen.deposit),
					redeem: Boolean(inOpen.redeem),
				},
				previous: {
					deposit: inPrevious.deposit?.claimed === false,
					redeem: inPrevious.redeem?.claimed === false,
				},
			}
		}),
	)

	const priceEpoch = async (id: bigint): Promise<void> => {
		const nav = price(1)
		console.log(`  + attesting NAV (${formatPrice(nav)})...`)
		await moveNavTo(c, nav)
		console.log("  ✓ NAV attested on oracle")
		console.log(`  + fulfilling Epoch ${id}...`)
		await waitForNotice(c, reader, id)
		await send(vault(c, outsider).fulfill_epoch({ epoch_id: id }))
		console.log(`  ✓ Epoch ${id} fulfilled`)
	}
	const claimDeposits = async (id: bigint, which: boolean[]): Promise<void> => {
		for (const [i, { name, key }] of subscribers.entries()) {
			if (!which[i]) continue
			await send(
				vault(c, key).claim_deposit({ holder: key.publicKey(), epoch_id: id }),
			)
			console.log(`  ✓ ${name} claimed its shares for Epoch ${id}`)
		}
	}

	const step = seedStep(positions)
	if (step.kind === "subscribe") {
		await moveNavTo(c, price(1))
		for (const [i, { name, key, whole }] of subscribers.entries()) {
			if (!step.deposit[i]) {
				console.log(`  • ${name} already requested a deposit in Epoch ${open}`)
				continue
			}
			console.log(
				`  + ${name} requesting a deposit of ${whole} USDC in Epoch ${open}...`,
			)
			await send(
				vault(c, key).request_deposit({
					holder: key.publicKey(),
					amount: usdc(whole),
				}),
			)
		}

		console.log(`  + closing Epoch ${open}...`)
		await send(vault(c, manager).close_epoch({ caller: manager.publicKey() }))
		console.log(`  ✓ Epoch ${open} closed`)

		await priceEpoch(open)
		await claimDeposits(open, [true, true])
	} else if (step.kind === "finish") {
		console.log(
			`  + finishing the subscription an earlier seed left in Epoch ${previous}...`,
		)
		const status = (await reader.get_epoch({ epoch_id: previous })).result
			?.status.tag
		if (status === "Pending") await priceEpoch(previous)
		await claimDeposits(previous, step.claim)
	} else {
		console.log(
			"  • holder-1 or holder-2 already holds shares or a request: skipping",
		)
	}

	// Update current epoch after potential transition
	currentEpoch = (await reader.current_epoch()).result
	console.log(`\nCurrent active epoch: ${currentEpoch}`)

	// 3. Treasury Deployment to Custodian
	console.log("\nStep 3: Treasury Reserve Deployment...")
	const freeReserve = (await reader.free_reserve()).result
	console.log(
		`Free reserve available in vault: ${formatAmount(freeReserve, decimals)} USDC`,
	)
	if (freeReserve >= usdc(4_000)) {
		console.log("  + deploying 4,000 USDC to custodian...")
		await send(
			vault(c, treasury).deploy_to_custodian({
				caller: treasury.publicKey(),
				assets: usdc(4_000),
			}),
		)
		console.log("  ✓ 4,000 USDC deployed to custodian")
	} else {
		console.log(
			"  • reserve already deployed or below threshold, skipping deployment",
		)
	}

	// 4. Open Epoch Pending Requests (for explorer/UI live testing)
	console.log(
		"\nStep 4: Populating Active Pipeline in Epoch " + currentEpoch + "...",
	)
	const epInfo = (await reader.get_epoch({ epoch_id: currentEpoch })).result
	const epStatus = epInfo?.status.tag ?? "Open"

	if (epStatus === "Open") {
		const h1Shares = (
			await tokenReader.balance({ account: holder1.publicKey() })
		).result
		const h1RedeemReq = (
			await reader.get_redeem_request({
				epoch_id: currentEpoch,
				holder: holder1.publicKey(),
			})
		).result
		if (!h1RedeemReq && h1Shares >= usdc(1_000)) {
			console.log("  + holder-1 requesting redemption of 1,000 shares...")
			await send(
				vault(c, holder1).request_redeem({
					holder: holder1.publicKey(),
					shares: usdc(1_000),
				}),
			)
			console.log("  ✓ holder-1 redemption requested")
		} else if (h1RedeemReq) {
			console.log(
				`  • holder-1 already has pending redemption of ${formatAmount(h1RedeemReq.shares, decimals)} shares`,
			)
		}

		const h3DepositReq = (
			await reader.get_deposit_request({
				epoch_id: currentEpoch,
				holder: holder3.publicKey(),
			})
		).result
		if (!h3DepositReq) {
			console.log("  + holder-3 requesting deposit of 2,500 USDC...")
			await freshFeed(c, price(1))
			await send(
				vault(c, holder3).request_deposit({
					holder: holder3.publicKey(),
					amount: usdc(2_500),
				}),
			)
			console.log("  ✓ holder-3 deposit requested")
		} else {
			console.log(
				`  • holder-3 already has pending deposit of ${formatAmount(h3DepositReq.amount, decimals)} USDC`,
			)
		}
	}

	// 5. Query and Print Final State Summary
	console.log("\n==================================================")
	console.log("             VAULT SEED STATE SUMMARY             ")
	console.log("==================================================\n")

	const finalEpoch = (await reader.current_epoch()).result
	const finalFree = (await reader.free_reserve()).result
	const finalEscrow = (await reader.cancellable_escrow()).result
	const custodianBal = await usdcBalance(c, custodian.publicKey())
	const vaultUsdc = await usdcBalance(c, c.deployment.contracts.async_vault)
	const oracleLatest = (await oracle(c, outsider).latest()).result

	console.log("--- ON-CHAIN METRICS ---")
	console.log(`Current Epoch:         #${finalEpoch} (Open)`)
	console.log(
		`Vault Liquid USDC:     ${formatAmount(vaultUsdc, decimals)} USDC`,
	)
	console.log(
		`  ├─ Free Reserve:     ${formatAmount(finalFree, decimals)} USDC`,
	)
	console.log(
		`  └─ Pending Escrow:   ${formatAmount(finalEscrow, decimals)} USDC`,
	)
	console.log(
		`Custodian Deployed:    ${formatAmount(custodianBal, decimals)} USDC`,
	)
	console.log(
		`Total Value Locked:    ${formatAmount(finalFree + custodianBal, decimals)} USDC (NAV basis)`,
	)
	console.log(
		`Latest Attested NAV:   ${formatPrice(oracleLatest.nav_per_share)}`,
	)

	console.log("\n--- CONTRACT ADDRESSES ---")
	console.table(c.deployment.contracts)

	console.log("\n--- DEMO ACCOUNTS & ROLES ---")
	const accountsSummary = []
	for (const [role, keypair] of Object.entries(c.keys)) {
		const pub = keypair.publicKey()
		const usdcBal = await usdcBalance(c, pub)
		const shares = (await tokenReader.balance({ account: pub })).result
		accountsSummary.push(
			accountRow(
				role,
				keypair,
				formatAmount(usdcBal, decimals),
				formatAmount(shares, decimals),
			),
		)
	}
	console.table(accountsSummary)

	console.log("\n--- ACTIVE REQUESTS IN EPOCH #" + finalEpoch + " ---")
	const activeRequests = []
	for (const [name, key] of [
		["holder-1", holder1],
		["holder-2", holder2],
		["holder-3", holder3],
	] as const) {
		const depReq = (
			await reader.get_deposit_request({
				epoch_id: finalEpoch,
				holder: key.publicKey(),
			})
		).result
		const redReq = (
			await reader.get_redeem_request({
				epoch_id: finalEpoch,
				holder: key.publicKey(),
			})
		).result
		if (depReq) {
			activeRequests.push({
				Account: name,
				Type: "Deposit",
				Amount: `${formatAmount(depReq.amount, decimals)} USDC`,
				Claimed: depReq.claimed,
			})
		}
		if (redReq) {
			activeRequests.push({
				Account: name,
				Type: "Redeem",
				Amount: `${formatAmount(redReq.shares, decimals)} Shares`,
				Claimed: redReq.claimed,
			})
		}
	}
	console.table(activeRequests)

	console.log("\n==================================================")
	console.log("       TESTNET SEEDING COMPLETED SUCCESSFULLY     ")
	console.log("==================================================\n")
}

main().catch((err: unknown) => {
	console.error("\n❌ Seed script failed:", err)
	process.exit(1)
})
