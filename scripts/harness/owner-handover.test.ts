import { setTimeout as sleep } from "node:timers/promises"

import {
	Address,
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
import { fund, ROLE_NAMES, submit, type Accounts } from "./lib/accounts.js"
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

const net = network()
if (net.name !== "local") {
	throw new Error(
		"the hand-over scenario needs the local network: it deploys a set of its own that leaves setup open",
	)
}

// A throwaway deploy, then 23 transactions and the comparison's reads, twice over.
const SCENARIO_MS = 600_000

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

	it(
		"refuses before any close when the setup key grants an extra role mid-way",
		async () => {
			let granted = false
			const refused = runHandover(
				runFor({
					present: async (tx) => {
						if (!granted) {
							granted = true
							await invoke(
								keys.governance,
								deployment.contracts.async_vault,
								"grant_role",
								guardianRole(stranger, keys.governance),
							)
						}
						await ownerSigns(tx)
					},
				}),
			)

			await expect(refused).rejects.toThrow(
				`vault role guardian has ${stranger}, which the configuration does not name`,
			)
			const { contracts } = await chain().read()
			for (const name of GOVERNED) {
				expect(contracts[name].admin).toBe(owner.publicKey())
				expect(contracts[name].setupOpen).toBe(true)
			}
		},
		SCENARIO_MS,
	)

	it(
		"once the owner revokes it, a re-run ends with the owner as admin of all seven, every setup closed, health clean and both setup accounts merged",
		async () => {
			await invoke(
				owner,
				deployment.contracts.async_vault,
				"revoke_role",
				guardianRole(stranger, owner),
			)

			await runHandover(runFor())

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
