import { setTimeout as sleep } from "node:timers/promises"

import {
	Address,
	Asset,
	BASE_FEE,
	Contract,
	Keypair,
	rpc,
	TransactionBuilder,
	xdr,
	type Transaction,
} from "@stellar/stellar-sdk"
import { beforeAll, describe, expect, it } from "vitest"

import { deployThrowaway, wasmOf } from "./deploy.js"
import {
	fund,
	pay,
	ROLE_NAMES,
	submit,
	trustline,
	type Accounts,
} from "./lib/accounts.js"
import { price, units } from "./lib/amounts.js"
import { type ClaimsRecord } from "./lib/claims-record.js"
import { KYC_TOPIC } from "./lib/claims.js"
import { connectTo, send, vault } from "./lib/clients.js"
import { configurationOf } from "./lib/configuration.js"
import { type Deployment } from "./lib/deployment.js"
import { rpcHandoverChain } from "./lib/handover-chain.js"
import {
	GOVERNED,
	runHandover,
	WIRING_FLAGS,
	type HandedOver,
	type HandoverRun,
} from "./lib/handover.js"
import { network } from "./lib/network.js"
import { rpcClaimsChain } from "./lib/onboarding-chain.js"
import { runClaims, type ClaimsRun, type ToSign } from "./lib/onboarding.js"
import { attest } from "./lib/oracle.js"
import { expectRefused } from "./lib/refused.js"

const net = network()
if (net.name !== "local") {
	throw new Error(
		"the hand-over scenario needs the local network: it deploys a set of its own that leaves setup open",
	)
}
// The hand-over compares the set with the default settings, the only ones mainnet deploys.
if (configurationOf(net).name !== "default") {
	throw new Error(
		"test:handover deploys its own set under the default configuration only: unset HARNESS_CONFIGURATION",
	)
}

// Measured on a local network: the throwaway deploy 46 to 85 s, the slowest step 32 s; about three and a half times the deploy.
const SCENARIO_MS = 300_000

const server = new rpc.Server(net.rpcUrl, { allowHttp: true })
const owner = Keypair.random()
const leftover = Keypair.random()
const stranger = Keypair.random().publicKey()
let deployment: Deployment
let keys: Accounts

beforeAll(async () => {
	;({ deployment, keys } = await deployThrowaway(
		net,
		wasmOf("async_vault"),
		true,
	))
	await fund(net, server, [owner, leftover])
}, SCENARIO_MS)

async function invoke(
	signer: Keypair,
	contractId: string,
	fn: string,
	args: xdr.ScVal[],
): Promise<void> {
	const source = await server.getAccount(signer.publicKey())
	const tx = new TransactionBuilder(source, {
		fee: BASE_FEE,
		networkPassphrase: net.passphrase,
	})
		.addOperation(new Contract(contractId).call(fn, ...args))
		.setTimeout(60)
		.build()
	const prepared = await server.prepareTransaction(tx)
	prepared.sign(signer)
	await submit(server, prepared)
}

const guardianRole = (account: string, caller: Keypair): xdr.ScVal[] => [
	new Address(account).toScVal(),
	xdr.ScVal.scvSymbol("guardian"),
	new Address(caller.publicKey()).toScVal(),
]

// Stands in for the owner's wallet: signs each printed transaction as is, then sends it.
async function ownerSigns(handed: HandedOver): Promise<void> {
	const tx = TransactionBuilder.fromXDR(
		handed.xdr,
		net.passphrase,
	) as Transaction
	expect(tx.hash().toString("hex")).toBe(handed.hash)
	expect(tx.source).toBe(owner.publicKey())
	tx.sign(owner)
	await submit(server, tx)
}

const runFor = (overrides: Partial<HandoverRun> = {}): HandoverRun => ({
	net,
	argv: [],
	env: {},
	commit: "",
	dryRun: false,
	deleteKeys: false,
	acknowledged: {},
	readConfig: () => ({
		owner: owner.publicKey(),
		leftoverTo: leftover.publicKey(),
		roles: Object.fromEntries(
			ROLE_NAMES.map((name) => [name, keys[name].publicKey()]),
		) as Record<(typeof ROLE_NAMES)[number], string>,
	}),
	readRecord: () => ({
		deployer: keys.deployer.publicKey(),
		governance: keys.governance.publicKey(),
		contracts: deployment.contracts,
		asset: deployment.asset.contract,
		wasmHashes: deployment.wasmHashes,
		startLedger: deployment.startLedger,
	}),
	readSetupKeys: () => ({
		deployer: keys.deployer,
		governance: keys.governance,
	}),
	connect: (contracts) => rpcHandoverChain(net, server, contracts),
	present: ownerSigns,
	now: () => Date.now(),
	sleep: (ms) => sleep(ms),
	pollMs: 1_000,
	deleteKeyFile: () => {
		throw new Error("this scenario has no key file")
	},
	log: (line) => console.log(line),
	...overrides,
})

const chain = () => rpcHandoverChain(net, server, deployment.contracts)

describe("a hand-over to the owner's wallet on the local network", () => {
	it(
		"a dry run on the deployment as the deploy left it sends nothing",
		async () => {
			const handed: HandedOver[] = []
			const before = await chain().read()

			await runHandover(
				runFor({
					dryRun: true,
					present: (tx) => {
						handed.push(tx)
						return Promise.resolve()
					},
				}),
			)

			expect(handed).toEqual([])
			const after = await chain().read()
			expect(after.contracts).toEqual(before.contracts)
			for (const name of GOVERNED) {
				expect(after.contracts[name].admin).toBe(keys.governance.publicKey())
				expect(after.contracts[name].setupOpen).toBe(true)
			}
		},
		SCENARIO_MS,
	)

	// The value the refusal tells the owner to pass, copied as an operator would.
	let reportOption = ""

	it(
		"refuses before any close when the setup key grants an extra role and the attester posts a report mid-way, naming the poster",
		async () => {
			let acted = false
			const refused = runHandover(
				runFor({
					present: async (tx) => {
						if (!acted) {
							acted = true
							await invoke(
								keys.governance,
								deployment.contracts.async_vault,
								"grant_role",
								guardianRole(stranger, keys.governance),
							)
							await attest(
								connectTo(net, deployment, keys),
								price(1),
								"a report posted during the hand-over",
							)
						}
						await ownerSigns(tx)
					},
				}),
			)

			const message = await refused.then(
				() => "",
				(error: unknown) => (error instanceof Error ? error.message : ""),
			)
			expect(message).toContain(
				`vault role guardian has ${stranger}, which the configuration does not name`,
			)
			expect(message).toContain(
				`Posted by ${keys.attester.publicKey()} at ledger`,
			)
			expect(message).toContain(": the configured attester;")
			reportOption = /--accept-report (\S+)/.exec(message)?.[1] ?? ""
			expect(reportOption).toMatch(/^\d+@\d+$/)
			const { contracts } = await chain().read()
			for (const name of GOVERNED) {
				expect(contracts[name].admin).toBe(owner.publicKey())
				expect(contracts[name].setupOpen).toBe(true)
			}
		},
		SCENARIO_MS,
	)

	it(
		"once the owner revokes the role, a re-run still refuses the report; with its acknowledgment it ends with the owner as admin of all seven, every setup closed, health clean and both setup accounts merged",
		async () => {
			await invoke(
				owner,
				deployment.contracts.async_vault,
				"revoke_role",
				guardianRole(stranger, owner),
			)
			await expect(runHandover(runFor())).rejects.toThrow(
				"the oracle holds a report, though the deploy leaves none",
			)

			await runHandover(runFor({ acknowledged: { report: reportOption } }))

			const { ledger, contracts } = await chain().read()
			for (const name of GOVERNED) {
				expect(contracts[name].admin).toBe(owner.publicKey())
				expect(contracts[name].setupOpen).toBe(false)
				const offer = contracts[name].offer
				expect(offer === undefined || offer.liveUntil < ledger).toBe(true)
			}
			const health = await chain().health()
			expect(health["setup_open"]).toBe(false)
			for (const flag of WIRING_FLAGS) expect(health[flag]).toBe(true)
			expect(await chain().exists(keys.governance.publicKey())).toBe(false)
			expect(await chain().exists(keys.deployer.publicKey())).toBe(false)
		},
		SCENARIO_MS,
	)

	it(
		"a second run finds nothing left to do and sends nothing",
		async () => {
			const handed: HandedOver[] = []

			await runHandover(
				runFor({
					present: (tx) => {
						handed.push(tx)
						return Promise.resolve()
					},
				}),
			)

			expect(handed).toEqual([])
		},
		SCENARIO_MS,
	)
})

describe("onboarding demonstration wallets after the hand-over", () => {
	const first = Keypair.random()
	const second = Keypair.random()
	const notOnboarded = Keypair.random()
	let kept: ClaimsRecord = { keys: [], claims: {} }
	let keysMade = 0

	// Stands in for each signer's wallet: the claim issuer's owner, then each wallet's holder.
	const signers = () =>
		new Map([
			[keys["kyc-provider"].publicKey(), keys["kyc-provider"]],
			[first.publicKey(), first],
			[second.publicKey(), second],
		])

	const claimsRun = (shown: ToSign[]): ClaimsRun => ({
		net,
		// Local fees are about twice mainnet's, and its 7-day minimum lifetime makes the first onboard extend the identity code: about 2.05 XLM.
		walletFeeCeiling: 100_000_000n,
		argv: [],
		env: {},
		commit: "",
		dryRun: false,
		readConfig: () => ({
			owner: owner.publicKey(),
			wallets: [first.publicKey(), second.publicKey()],
			roles: Object.fromEntries(
				ROLE_NAMES.map((name) => [name, keys[name].publicKey()]),
			) as Record<(typeof ROLE_NAMES)[number], string>,
		}),
		readRecord: () => ({
			deployer: keys.deployer.publicKey(),
			governance: keys.governance.publicKey(),
			contracts: deployment.contracts,
			asset: deployment.asset,
		}),
		readClaims: () => structuredClone(kept),
		writeClaims: (record) => {
			kept = structuredClone(record)
		},
		newKey: () => {
			keysMade += 1
			return Keypair.random()
		},
		connect: ({ contracts, asset }) =>
			rpcClaimsChain(
				net,
				server,
				contracts,
				new Asset(asset.code, asset.issuer),
			),
		present: async (tx) => {
			shown.push(tx)
			const signer = signers().get(tx.signer)
			if (signer === undefined) throw new Error(`no test key for ${tx.signer}`)
			const envelope = TransactionBuilder.fromXDR(
				tx.xdr,
				net.passphrase,
			) as Transaction
			envelope.sign(signer)
			await submit(server, envelope)
		},
		now: () => Date.now(),
		sleep: (ms) => sleep(ms),
		pollMs: 1_000,
		log: (line) => console.log(line),
	})

	const fnOf = (tx: ToSign) => tx.description.split("(")[0]

	it(
		"one key signs both claims, the claim issuer's owner allows it, and two wallets onboard themselves",
		async () => {
			await fund(net, server, [first, second, notOnboarded])
			const shown: ToSign[] = []

			await runClaims(claimsRun(shown))

			expect(shown.map((tx) => [tx.signer, fnOf(tx)])).toEqual([
				[keys["kyc-provider"].publicKey(), "allow_key"],
				[first.publicKey(), "onboard"],
				[second.publicKey(), "onboard"],
			])
			expect(keysMade).toBe(1)
			const again: ToSign[] = []
			await runClaims(claimsRun(again))
			expect(again).toEqual([])
			expect(keysMade).toBe(1)
		},
		SCENARIO_MS,
	)

	it(
		"an onboarded wallet's deposit request is accepted, and one from a wallet never onboarded is refused",
		async () => {
			const c = connectTo(net, deployment, keys)
			const decimals = 7
			for (const holder of [first, notOnboarded]) {
				await trustline(net, server, holder, c.asset)
				await pay(net, server, keys.issuer, holder.publicKey(), c.asset, "100")
			}
			await attest(c, price(1), "first NAV after the hand-over")

			await send(
				vault(c, first).request_deposit({
					holder: first.publicKey(),
					amount: units(10, decimals),
				}),
				"onboarded wallet requests a deposit",
			)
			const refused = vault(c, notOnboarded)
			expectRefused(
				await refused.request_deposit({
					holder: notOnboarded.publicKey(),
					amount: units(10, decimals),
				}),
				refused,
				"NotAllowlisted",
			)
		},
		SCENARIO_MS,
	)

	it(
		"after the owner removes the key, a new key signs fresh claims that the wallets add to their identities",
		async () => {
			const [removed] = kept.keys
			if (removed === undefined) throw new Error("no key was made")
			await invoke(
				keys["kyc-provider"],
				deployment.contracts.claim_issuer,
				"remove_key",
				[
					xdr.ScVal.scvBytes(
						Keypair.fromPublicKey(removed.publicKey).rawPublicKey(),
					),
					new Address(deployment.contracts.claim_topics).toScVal(),
					xdr.ScVal.scvU32(KYC_TOPIC),
				],
			)
			const shown: ToSign[] = []

			await runClaims(claimsRun(shown))

			expect(shown.map((tx) => [tx.signer, fnOf(tx)])).toEqual([
				[keys["kyc-provider"].publicKey(), "allow_key"],
				[first.publicKey(), "add_claim"],
				[second.publicKey(), "add_claim"],
			])
			expect(keysMade).toBe(2)
			const again: ToSign[] = []
			await runClaims(claimsRun(again))
			expect(again).toEqual([])
		},
		SCENARIO_MS,
	)
})
