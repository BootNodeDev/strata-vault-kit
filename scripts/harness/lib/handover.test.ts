import {
	Account,
	Contract,
	Keypair,
	SorobanDataBuilder,
	StrKey,
	TransactionBuilder,
	type Transaction,
} from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import { ROLE_NAMES, type RoleName } from "./accounts.js"
import { classicAmount } from "./balances.js"
import { type ContractName } from "./deployment.js"
import {
	acknowledgedFrom,
	COMPLIANCE_HOOKS,
	WIND_DOWN_DELAY_SECS,
	type ClearedMark,
	type SetExpectation,
	type SetFacts,
	type StoredReport,
} from "./handover-comparison.js"
import {
	decodeOwnerTransaction,
	GOVERNED,
	OFFER_LEDGERS,
	OWNER_FEE_CEILING_STROOPS,
	planHandover,
	runHandover,
	WIRING_FLAGS,
	type ChainState,
	type GovernedName,
	type GovernedState,
	type HandedOver,
	type HandoverChain,
	type HandoverRecord,
	type HandoverRun,
	type OwnerAction,
	type TxStatus,
} from "./handover.js"
import { ownerProblems, type HandoverConfig } from "./mainnet.js"
import { networkNamed } from "./network.js"

const LEDGER = 1_000
const COMMIT = "0123456789abcdef0123456789abcdef01234567"
const setupKey = Keypair.random().publicKey()
const owner = Keypair.random().publicKey()
const stranger = Keypair.random().publicKey()

const fresh = (): GovernedState => ({
	admin: setupKey,
	offer: undefined,
	setupOpen: true,
})
const offered = (liveUntil = LEDGER + OFFER_LEDGERS): GovernedState => ({
	...fresh(),
	offer: { to: owner, liveUntil },
})
const accepted = (): GovernedState => ({
	admin: owner,
	offer: undefined,
	setupOpen: true,
})
const closed = (): GovernedState => ({
	admin: owner,
	offer: undefined,
	setupOpen: false,
})

const stateOf = (
	pick: (name: GovernedName) => GovernedState,
	ledger = LEDGER,
): ChainState => ({
	ledger,
	contracts: Object.fromEntries(
		GOVERNED.map((name) => [name, pick(name)]),
	) as Record<GovernedName, GovernedState>,
})

const plan = (state: ChainState) => planHandover(state, { setupKey, owner })
const OTHER_SIX = GOVERNED.filter((name) => name !== "async_vault")

describe("planHandover", () => {
	it("offers every contract of a fresh deployment, from the setup key", () => {
		expect(plan(stateOf(fresh))).toEqual(
			GOVERNED.map((contract) => ({ kind: "offer", contract })),
		)
	})

	it("has the owner accept every offer, then close the other six, the vault last", () => {
		expect(plan(stateOf(() => offered()))).toEqual(
			GOVERNED.map((contract) => ({ kind: "accept", contract })),
		)
		expect(plan(stateOf(accepted))).toEqual(
			OTHER_SIX.map((contract) => ({ kind: "close", contract })),
		)
		expect(
			plan(stateOf((name) => (name === "async_vault" ? accepted() : closed()))),
		).toEqual([{ kind: "close", contract: "async_vault" }])
		expect(plan(stateOf(closed))).toEqual([])
	})

	it("picks up from any partial state, setup key's part first", () => {
		const partial: Record<GovernedName, GovernedState> = {
			share_token: closed(),
			claim_topics: accepted(),
			identity_registry: offered(),
			identity_verifier: fresh(),
			compliance: closed(),
			nav_oracle: offered(),
			async_vault: fresh(),
		}

		expect(plan(stateOf((name) => partial[name]))).toEqual([
			{ kind: "offer", contract: "identity_verifier" },
			{ kind: "offer", contract: "async_vault" },
			{ kind: "accept", contract: "identity_registry" },
			{ kind: "accept", contract: "nav_oracle" },
			{ kind: "close", contract: "claim_topics" },
		])
	})

	it("never closes the vault before the other six", () => {
		for (const open of OTHER_SIX) {
			const state = stateOf((name) =>
				name === "async_vault" || name === open ? accepted() : closed(),
			)
			expect(plan(state)).toEqual([{ kind: "close", contract: open }])
		}
	})

	it("offers again when an offer has expired or would expire before the owner signs", () => {
		const expired = stateOf(() => offered(LEDGER - 1))
		const closing = stateOf(() => offered(LEDGER + 10))

		for (const state of [expired, closing]) {
			expect(plan(state)).toEqual(
				GOVERNED.map((contract) => ({ kind: "offer", contract })),
			)
		}
	})

	it("closes a contract under the owner whose expired offer is still stored", () => {
		const state = stateOf((name) =>
			name === "claim_topics"
				? { ...accepted(), offer: { to: owner, liveUntil: LEDGER - 1 } }
				: closed(),
		)

		expect(plan(state)).toEqual([{ kind: "close", contract: "claim_topics" }])
	})

	it("offers again over an expired offer to someone else", () => {
		const state = stateOf((name) =>
			name === "claim_topics"
				? { ...fresh(), offer: { to: stranger, liveUntil: LEDGER - 1 } }
				: closed(),
		)

		expect(plan(state)).toEqual([{ kind: "offer", contract: "claim_topics" }])
	})

	it.each([
		[
			"an admin that is neither the setup key nor the owner",
			{ ...fresh(), admin: stranger },
			`claim_topics is administered by ${stranger}`,
		],
		[
			"an offer to anyone else",
			{ ...fresh(), offer: { to: stranger, liveUntil: LEDGER + 50 } },
			`claim_topics has a pending offer to ${stranger}`,
		],
		[
			"an offer pending while the owner is admin",
			{ ...accepted(), offer: { to: stranger, liveUntil: LEDGER + 50 } },
			`claim_topics has a pending offer to ${stranger}`,
		],
		[
			"an offer to the owner still pending after it became admin",
			{ ...accepted(), offer: { to: owner, liveUntil: LEDGER + 50 } },
			`claim_topics has a pending offer to ${owner}`,
		],
		[
			"a setup closed under the setup key",
			{ ...fresh(), setupOpen: false },
			"claim_topics closed its setup under the setup key",
		],
		["no admin", { ...fresh(), admin: undefined }, "claim_topics has no admin"],
	])("refuses %s, naming the contract", (_, broken, message) => {
		const state = stateOf((name) =>
			name === "claim_topics" ? broken : fresh(),
		)

		expect(() => plan(state)).toThrow(message)
	})
})

const randomRoles = (): Record<RoleName, string> =>
	Object.fromEntries(
		ROLE_NAMES.map((name) => [name, Keypair.random().publicKey()]),
	) as Record<RoleName, string>

describe("ownerProblems", () => {
	const keys = { deployer: Keypair.random().publicKey(), governance: setupKey }
	const config = (address: string): HandoverConfig => ({
		owner: address,
		leftoverTo: Keypair.random().publicKey(),
		roles: randomRoles(),
	})

	it("passes an owner of its own", () => {
		expect(ownerProblems(config(owner), keys)).toEqual([])
	})

	it("refuses an owner that is treasury, compliance, a setup key or no account", () => {
		const treasury = config(owner)
		treasury.owner = treasury.roles.treasury
		const compliance = config(owner)
		compliance.owner = compliance.roles.compliance

		expect(ownerProblems(treasury, keys)).toEqual([
			"owner is roles.treasury, which the vault refuses as governance",
		])
		expect(ownerProblems(compliance, keys)).toEqual([
			"owner is roles.compliance, which the vault refuses as governance",
		])
		expect(ownerProblems(config(keys.deployer), keys)).toEqual([
			"owner is a setup key the harness holds",
		])
		expect(ownerProblems(config(setupKey), keys)).toEqual([
			"owner is a setup key the harness holds",
		])
		expect(ownerProblems(config(""), keys)).toEqual([
			"owner is not an account address (G...)",
		])
	})
})

const net = networkNamed("local")
// A report an attester posted while setup was open, and the mark a clear of it leaves.
const REPORT: StoredReport = {
	navPerShare: 100_000_000_000_000n,
	acceptedAt: 1_796_155_961n,
	expiresAt: 1_796_159_561n,
	proofHash: "ab".repeat(32),
	proofUri: "ipfs://proof",
}
const CLEARED: ClearedMark = {
	navPerShare: 100_000_000_000_000n,
	clearedAt: 1_796_156_200n,
}

const contractId = (seed: number) =>
	StrKey.encodeContract(Buffer.alloc(32, seed))
const CONTRACTS = {
	share_token: contractId(1),
	claim_topics: contractId(2),
	identity_registry: contractId(3),
	identity_verifier: contractId(4),
	compliance: contractId(5),
	nav_oracle: contractId(6),
	async_vault: contractId(7),
	claim_issuer: contractId(8),
	sep40_feed: contractId(9),
} satisfies Record<ContractName, string>
const GOVERNED_IDS = Object.fromEntries(
	GOVERNED.map((name) => [name, CONTRACTS[name]]),
) as Record<GovernedName, string>
const FUNCTION: Record<OwnerAction["kind"], string> = {
	accept: "accept_admin_transfer",
	close: "finish_setup",
}

// A transaction as the RPC assembles it: one call, Soroban data, the fee included.
function assembled(
	action: OwnerAction,
	source: string,
	validSeconds: number,
	fee = "100",
): string {
	return new TransactionBuilder(new Account(source, "41"), {
		fee,
		networkPassphrase: net.passphrase,
	})
		.addOperation(
			new Contract(GOVERNED_IDS[action.contract]).call(FUNCTION[action.kind]),
		)
		.setSorobanData(new SorobanDataBuilder().setResourceFee(150_000).build())
		.setTimeout(validSeconds)
		.build()
		.toXDR()
}

/** Settings exactly as the deploy leaves them and the configuration names them. */
function factsMatching(expected: SetExpectation): SetFacts {
	const { contracts: c, roles } = expected
	return {
		vault: {
			roles: {
				manager: [roles.manager],
				treasury: [roles.treasury],
				guardian: [roles.guardian],
			},
			custodian: roles.custodian,
			notice: BigInt(expected.vault.notice_secs),
			minEpochDuration: BigInt(expected.vault.min_epoch_duration_secs),
			depositCap: undefined,
			windDownDelay: WIND_DOWN_DELAY_SECS,
			windDownProposed: false,
			paused: false,
			asset: expected.asset,
			shareToken: c.share_token,
			oracle: c.nav_oracle,
			pendingChanges: 0,
		},
		oracle: {
			roles: { attester: [roles.attester], guardian: [roles.guardian] },
			vault: c.async_vault,
			config: { ...expected.oracle },
			paused: false,
			report: undefined,
			poster: undefined,
			cleared: undefined,
			pendingChanges: 0,
		},
		token: {
			roles: {
				compliance: [roles.compliance, roles["compliance-backup"]],
				manager: [c.async_vault],
			},
			vault: c.async_vault,
			compliance: c.compliance,
			identityVerifier: c.identity_verifier,
			totalSupply: 0n,
			paused: false,
			frozen: [],
			pendingChanges: 0,
		},
		compliance: {
			vault: c.async_vault,
			linkedTokens: [c.share_token],
			modules: Object.fromEntries(
				COMPLIANCE_HOOKS.map((hook) => [hook, []]),
			) as unknown as SetFacts["compliance"]["modules"],
			pendingChanges: 0,
		},
		topics: {
			vault: c.async_vault,
			topics: [1],
			issuers: [c.claim_issuer],
			issuerTopics: { [c.claim_issuer]: [1] },
			issuerWasm: expected.wasmHashes.claim_issuer,
			pendingChanges: 0,
		},
		registry: {
			vault: c.async_vault,
			verifier: c.identity_verifier,
			compliance: roles.compliance,
			identityWasm: expected.wasmHashes.investor_identity,
			pendingChanges: 0,
		},
		verifier: {
			vault: c.async_vault,
			registry: c.identity_registry,
			topics: c.claim_topics,
			protocolAddresses: [c.async_vault],
			pendingChanges: 0,
		},
		feed: { vault: c.async_vault, pendingChanges: 0 },
	}
}

// Plays the contracts' rules for offers, accepts and closes; each transaction moves the ledger on.
function fakeChain(
	start: ChainState,
	expected: () => SetExpectation,
	maxEntryTtl = 3_110_400,
) {
	const state = structuredClone(start)
	const sent: string[] = []
	const handed: HandedOver[] = []
	const statuses = new Map<string, TxStatus>()
	const accounts = new Set([owner])
	const live = (contract: GovernedState) =>
		contract.offer !== undefined && contract.offer.liveUntil >= state.ledger
	let facts: SetFacts | undefined
	const chain: HandoverChain = {
		contracts: GOVERNED_IDS,
		passphrase: () => Promise.resolve(net.passphrase),
		read: () => Promise.resolve(structuredClone(state)),
		readContract: (name) =>
			Promise.resolve(structuredClone(state.contracts[name])),
		maxEntryTtl: () => Promise.resolve(maxEntryTtl),
		offer(signer, contract, to, liveUntil) {
			const target = state.contracts[contract]
			if (target.admin !== signer.publicKey() || !target.setupOpen)
				return Promise.reject(new Error(`${contract} refuses the offer`))
			sent.push(`offer ${contract} by ${signer.publicKey()} until ${liveUntil}`)
			target.offer = { to, liveUntil }
			state.ledger += 1
			return Promise.resolve()
		},
		prepare: (action, source, validSeconds) =>
			Promise.resolve(assembled(action, source, validSeconds)),
		status: (hash) =>
			Promise.resolve(statuses.get(hash) ?? { kind: "pending" }),
		facts: () =>
			Promise.resolve(structuredClone(facts ?? factsMatching(expected()))),
		health: () =>
			Promise.resolve({
				setup_open: false,
				...Object.fromEntries(WIRING_FLAGS.map((flag) => [flag, true])),
			}),
		exists: (address) => Promise.resolve(accounts.has(address)),
		merge(from, to) {
			sent.push(`merge ${from.publicKey()} into ${to}`)
			accounts.delete(from.publicKey())
			return Promise.resolve()
		},
	}
	// The owner's wallet: signs what it is shown, and the contract applies or refuses it.
	const sign = (tx: HandedOver): Promise<void> => {
		handed.push(tx)
		const decoded = decodeOwnerTransaction(net, tx.xdr)
		const name = GOVERNED.find((n) => GOVERNED_IDS[n] === decoded.contractId)
		if (name === undefined) throw new Error("unknown contract")
		const target = state.contracts[name]
		let applied = false
		if (
			decoded.fn === "accept_admin_transfer" &&
			live(target) &&
			target.offer?.to === decoded.source
		) {
			target.admin = decoded.source
			target.offer = undefined
			applied = true
		}
		const sixClosed = GOVERNED.filter((n) => n !== "async_vault").every(
			(n) => !state.contracts[n].setupOpen,
		)
		if (
			decoded.fn === "finish_setup" &&
			target.admin === decoded.source &&
			target.setupOpen &&
			!live(target) &&
			(name !== "async_vault" || sixClosed)
		) {
			target.setupOpen = false
			applied = true
		}
		state.ledger += 1
		statuses.set(
			tx.hash,
			applied
				? { kind: "success" }
				: { kind: "failed", result: "txFailed, invokeHostFunctionTrapped" },
		)
		return Promise.resolve()
	}
	const setFacts = (change: (facts: SetFacts) => void) => {
		facts = factsMatching(expected())
		change(facts)
	}
	return { chain, sent, handed, sign, accounts, state, setFacts, statuses }
}

interface Setup {
	governance: Keypair
	deployer: Keypair
}

function runWith(
	pick: (setup: Setup) => ChainState,
	overrides: (setup: Setup) => Partial<HandoverRun> = () => ({}),
	maxEntryTtl?: number,
) {
	const setup = { governance: Keypair.random(), deployer: Keypair.random() }
	const steps: string[] = []
	const log: string[] = []
	const leftoverTo = Keypair.random().publicKey()
	const roles = randomRoles()
	const record: HandoverRecord = {
		deployer: setup.deployer.publicKey(),
		governance: setup.governance.publicKey(),
		contracts: CONTRACTS,
		asset: contractId(10),
		wasmHashes: {
			claim_issuer: "aa".repeat(32),
			investor_identity: "bb".repeat(32),
		},
		startLedger: 1,
	}
	const expected = (): SetExpectation => ({
		contracts: CONTRACTS,
		asset: record.asset,
		wasmHashes: record.wasmHashes,
		roles,
		owner,
		setupKeys: [record.deployer, record.governance],
		oracle: net.oracle,
		vault: net.vault,
	})
	const fake = fakeChain(pick(setup), expected, maxEntryTtl)
	fake.accounts.add(setup.governance.publicKey())
	fake.accounts.add(setup.deployer.publicKey())
	const run: HandoverRun = {
		net,
		argv: [],
		env: {},
		commit: COMMIT,
		dryRun: false,
		deleteKeys: false,
		acknowledged: {},
		readConfig: () => {
			steps.push("config")
			return { owner, leftoverTo, roles }
		},
		readRecord: () => {
			steps.push("record")
			return record
		},
		readSetupKeys: () => {
			steps.push("keys")
			return setup
		},
		connect: () => fake.chain,
		present: fake.sign,
		now: () => 0,
		sleep: () => Promise.resolve(),
		pollMs: 0,
		deleteKeyFile: () => {
			steps.push("delete keys")
		},
		log: (line) => log.push(line),
		...overrides(setup),
	}
	return { run, steps, log, leftoverTo, roles, ...setup, ...fake }
}

// A deployment as the deploy leaves it: every contract under the setup key.
const leftOpen = ({ governance }: Setup) =>
	stateOf(() => ({ ...fresh(), admin: governance.publicKey() }))

const actionsOf = (handed: HandedOver[]) =>
	handed.map((tx) => `${tx.action.kind} ${tx.action.contract}`)

describe("decodeOwnerTransaction", () => {
	it("reads the source, contract, function, fee and validity from the XDR itself", () => {
		const xdr = assembled(
			{ kind: "close", contract: "async_vault" },
			owner,
			1_800,
		)
		const tx = TransactionBuilder.fromXDR(xdr, net.passphrase) as Transaction

		const decoded = decodeOwnerTransaction(net, xdr)

		expect(decoded).toMatchObject({
			source: owner,
			contractId: CONTRACTS.async_vault,
			fn: "finish_setup",
			args: [],
			fee: BigInt(tx.fee),
			hash: tx.hash().toString("hex"),
		})
		expect(decoded.validUntil.getTime()).toBe(
			Number(tx.timeBounds?.maxTime) * 1000,
		)
	})
})

describe("runHandover", () => {
	it("hands a fresh deployment over: seven offers, fourteen owner transactions with the vault last, then the merges", async () => {
		const { run, sent, handed, leftoverTo, governance, deployer, log } =
			runWith(leftOpen)

		await runHandover(run)

		expect(sent).toEqual([
			...GOVERNED.map(
				(name, index) =>
					`offer ${name} by ${governance.publicKey()} until ${LEDGER + index + OFFER_LEDGERS}`,
			),
			`merge ${governance.publicKey()} into ${leftoverTo}`,
			`merge ${deployer.publicKey()} into ${leftoverTo}`,
		])
		expect(actionsOf(handed)).toEqual([
			...GOVERNED.map((name) => `accept ${name}`),
			...OTHER_SIX.map((name) => `close ${name}`),
			"close async_vault",
		])
		expect(log.join("\n")).toContain(".env.keys")
	})

	it("describes each transaction from its decoded XDR, fee and validity included, with a signing link", async () => {
		const { run, handed } = runWith(leftOpen)

		await runHandover(run)

		const [first] = handed
		if (first === undefined) throw new Error("nothing handed over")
		const decoded = decodeOwnerTransaction(net, first.xdr)
		expect(first.hash).toBe(decoded.hash)
		expect(first.description).toBe(
			`accept_admin_transfer() on share_token ${CONTRACTS.share_token}, from ${owner}, fee at most ${classicAmount(decoded.fee)} XLM, valid until ${decoded.validUntil.toISOString()}`,
		)
		expect(first.labLink).toBe(
			`https://lab.stellar.org/transaction/cli-sign?networkPassphrase=${encodeURIComponent(net.passphrase)}&xdr=${encodeURIComponent(first.xdr)}`,
		)
	})

	it("a dry run prints the plan and sends nothing", async () => {
		const { run, sent, handed, steps, log } = runWith(leftOpen, () => ({
			dryRun: true,
		}))

		await runHandover(run)

		expect(sent).toEqual([])
		expect(handed).toEqual([])
		expect(steps).not.toContain("keys")
		expect(log.join("\n")).toContain("offer share_token")
	})

	it("a mainnet run without the confirmation refuses before reading keys", async () => {
		const { run, sent, steps } = runWith(leftOpen, () => ({
			net: networkNamed("mainnet"),
			argv: ["node", "handover.ts", "--network", "mainnet"],
		}))

		await expect(runHandover(run)).rejects.toThrow(
			"a mainnet hand-over asks you to set CONFIRM_MAINNET",
		)
		expect(steps).toEqual([])
		expect(sent).toEqual([])
	})

	it("refuses testnet", async () => {
		const { run, steps } = runWith(leftOpen, () => ({
			net: networkNamed("testnet"),
		}))

		await expect(runHandover(run)).rejects.toThrow(
			"handover does not run on testnet",
		)
		expect(steps).toEqual([])
	})

	it("refuses an RPC that serves another network before reading or building anything", async () => {
		const { run, sent, chain, steps } = runWith(leftOpen)
		chain.passphrase = () =>
			Promise.resolve("Test SDF Network ; September 2015")

		await expect(runHandover(run)).rejects.toThrow(
			'serves "Test SDF Network ; September 2015"',
		)
		expect(steps).not.toContain("keys")
		expect(sent).toEqual([])
	})

	it.each(["treasury", "compliance"] as const)(
		"refuses an owner equal to %s before anything is sent",
		async (role) => {
			const { run, sent, handed } = runWith(leftOpen)
			const config = run.readConfig()
			config.owner = config.roles[role]

			await expect(
				runHandover({ ...run, readConfig: () => config }),
			).rejects.toThrow(`owner is roles.${role}`)
			expect(sent).toEqual([])
			expect(handed).toEqual([])
		},
	)

	it("refuses an owner equal to a setup key before anything is sent", async () => {
		const { run, sent } = runWith(leftOpen, ({ governance }) => ({
			readConfig: () => ({
				owner: governance.publicKey(),
				leftoverTo: Keypair.random().publicKey(),
				roles: randomRoles(),
			}),
		}))

		await expect(runHandover(run)).rejects.toThrow(
			"owner is a setup key the harness holds",
		)
		expect(sent).toEqual([])
	})

	it("caps the offer's window at what the network allows for a temporary entry", async () => {
		const { run, sent } = runWith(leftOpen, () => ({}), 1_000)

		await runHandover(run)

		expect(sent[0]).toMatch(new RegExp(`until ${LEDGER + 999}$`))
	})

	it("refuses a prepared transaction whose fee is above the ceiling, handing nothing over", async () => {
		const { run, chain, handed } = runWith(leftOpen)
		chain.prepare = (action, source, validSeconds) =>
			Promise.resolve(
				assembled(
					action,
					source,
					validSeconds,
					String(OWNER_FEE_CEILING_STROOPS + 1n),
				),
			)

		await expect(runHandover(run)).rejects.toThrow(
			"above the 1.0000000 XLM ceiling",
		)
		expect(handed).toEqual([])
	})

	it("refuses a prepared transaction that calls something else", async () => {
		const { run, chain, handed } = runWith(leftOpen)
		chain.prepare = (action, source, validSeconds) =>
			Promise.resolve(
				assembled({ ...action, contract: "async_vault" }, source, validSeconds),
			)

		await expect(runHandover(run)).rejects.toThrow(
			"the prepared transaction is not accept_admin_transfer() on share_token",
		)
		expect(handed).toEqual([])
	})

	it("refuses a prepared transaction from another source than the owner", async () => {
		const { run, chain, handed } = runWith(leftOpen)
		chain.prepare = (action, _source, validSeconds) =>
			Promise.resolve(assembled(action, stranger, validSeconds))

		await expect(runHandover(run)).rejects.toThrow(`from ${stranger}`)
		expect(handed).toEqual([])
	})

	it("stops with a clear message when the owner's transaction does not land in time", async () => {
		let clock = Date.now()
		const { run, sent } = runWith(leftOpen, () => ({
			present: () => Promise.resolve(),
			now: () => (clock += 10 * 60 * 1000),
		}))

		await expect(runHandover(run)).rejects.toThrow(
			"run handover again for a fresh one",
		)
		expect(sent).toHaveLength(GOVERNED.length)
	})

	it("reports a failed owner transaction as soon as the network says so, with its result", async () => {
		const { run, statuses } = runWith(leftOpen, () => ({
			present: (tx) => {
				statuses.set(tx.hash, {
					kind: "failed",
					result: "txFailed, invokeHostFunctionTrapped",
				})
				return Promise.resolve()
			},
			now: () => {
				throw new Error("the clock should not be needed")
			},
		}))

		await expect(runHandover(run)).rejects.toThrow(
			"accept share_token failed on the network (txFailed, invokeHostFunctionTrapped)",
		)
	})

	it("counts a step done when its effect lands under another transaction, and says so", async () => {
		const { run, sign, handed, log } = runWith(leftOpen)
		run.present = (tx) => sign({ ...tx, hash: "rebuilt by the wallet" })

		await runHandover(run)

		expect(handed).toHaveLength(14)
		expect(log.join("\n")).toContain(
			"accept share_token landed under another transaction than the printed",
		)
	})

	it("does not call a printed transaction another's when it lands between two reads", async () => {
		const { run, chain, sign, log } = runWith(leftOpen)
		const shown = new Map<string, HandedOver>()
		run.present = (tx) => {
			shown.set(tx.hash, tx)
			return Promise.resolve()
		}
		const status = chain.status.bind(chain)
		chain.status = async (hash) => {
			const tx = shown.get(hash)
			if (tx === undefined) return status(hash)
			shown.delete(hash)
			await sign(tx)
			return { kind: "pending" }
		}

		await runHandover(run)

		expect(log.join("\n")).not.toContain("landed under another transaction")
	})

	it("a re-run once both setup accounts are gone skips the comparison and can delete the key file", async () => {
		const { run, steps, log, setFacts, accounts, governance, deployer } =
			runWith(
				() => stateOf(closed),
				() => ({ deleteKeys: true }),
			)
		accounts.delete(governance.publicKey())
		accounts.delete(deployer.publicKey())
		setFacts((facts) => (facts.oracle.report = REPORT))

		await runHandover(run)

		expect(log.join("\n")).toContain(
			"the hand-over is over, so the chain is not compared again",
		)
		expect(steps.at(-1)).toBe("delete keys")
	})

	it("a run after the hand-over says it is over without reading the key file", async () => {
		const { run, log, accounts, governance, deployer, handed } = runWith(
			() => stateOf(closed),
			() => ({
				readSetupKeys: () => {
					throw new Error(
						"no key file .env.keys.mainnet: restore it from your backup, or deploy again to create it",
					)
				},
			}),
		)
		accounts.delete(governance.publicKey())
		accounts.delete(deployer.publicKey())

		await runHandover(run)

		expect(handed).toEqual([])
		expect(log.join("\n")).toContain("the hand-over is over")
	})

	it("refuses to call the hand-over over, and keeps the key file, while a contract is still under the setup key", async () => {
		const { run, steps, accounts, governance, deployer, handed } = runWith(
			({ governance }) =>
				stateOf((name) =>
					name === "nav_oracle"
						? { ...fresh(), admin: governance.publicKey() }
						: closed(),
				),
			() => ({ deleteKeys: true }),
		)
		accounts.delete(governance.publicKey())
		accounts.delete(deployer.publicKey())

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow(
			`both setup accounts are gone, but nav_oracle (admin ${governance.publicKey()}, setup open) is not under the owner with setup closed`,
		)
		await expect(refused).rejects.toThrow(
			"was kept: it holds the governance key, and an account with that key can be created again",
		)
		expect(steps).not.toContain("delete keys")
		expect(handed).toEqual([])
	})

	it("retries a read that fails for a moment", async () => {
		const { run, chain, handed } = runWith(leftOpen)
		const read = chain.read.bind(chain)
		let failures = 2
		chain.read = () =>
			failures-- > 0 ? Promise.reject(new Error("503")) : read()

		await runHandover(run)

		expect(handed).toHaveLength(14)
	})

	it("a dry run retries a read that fails for a moment, as the real run does", async () => {
		const { run, chain, handed, log } = runWith(leftOpen, () => ({
			dryRun: true,
		}))
		const read = chain.read.bind(chain)
		const facts = chain.facts.bind(chain)
		let readFailures = 1
		let factFailures = 1
		const transient = new Error(
			"could not query captive core: http request failed with non-200 status code (404)",
		)
		chain.read = () => (readFailures-- > 0 ? Promise.reject(transient) : read())
		chain.facts = (expected, from) =>
			factFailures-- > 0 ? Promise.reject(transient) : facts(expected, from)

		await runHandover(run)

		expect(handed).toEqual([])
		expect(log.join("\n")).toContain("dry run of the hand-over")
	})

	it("stops after a read fails three times in a row", async () => {
		const { run, chain, sent } = runWith(leftOpen)
		chain.read = () => Promise.reject(new Error("503"))

		await expect(runHandover(run)).rejects.toThrow(
			"reading the contracts failed 3 times in a row (503)",
		)
		expect(sent).toEqual([])
	})

	it("deletes the key file only when asked, after both setup accounts are gone", async () => {
		const { run, steps } = runWith(leftOpen, () => ({ deleteKeys: true }))

		await runHandover(run)

		expect(steps.at(-1)).toBe("delete keys")
	})

	it("keeps the key file while a setup account still exists", async () => {
		const { run, steps, chain } = runWith(leftOpen, () => ({
			deleteKeys: true,
		}))
		chain.merge = () => Promise.resolve()

		await expect(runHandover(run)).rejects.toThrow("still exists")
		expect(steps).not.toContain("delete keys")
	})

	it("refuses to finish while the vault's health shows a broken wire", async () => {
		const { run, chain, sent } = runWith(leftOpen)
		chain.health = () =>
			Promise.resolve({
				setup_open: false,
				...Object.fromEntries(WIRING_FLAGS.map((flag) => [flag, true])),
				identity_ready: false,
			})

		await expect(runHandover(run)).rejects.toThrow("identity_ready")
		expect(sent.some((line) => line.startsWith("merge"))).toBe(false)
	})

	it("a re-run after a stop does only what is left", async () => {
		const { run, sent, handed } = runWith(({ governance }) =>
			stateOf((name) =>
				name === "async_vault"
					? { ...fresh(), admin: governance.publicKey() }
					: closed(),
			),
		)

		await runHandover(run)

		expect(sent[0]).toMatch(/^offer async_vault /)
		expect(actionsOf(handed)).toEqual([
			"accept async_vault",
			"close async_vault",
		])
	})
})

describe("the comparison with the configuration", () => {
	type Change = (facts: SetFacts, roles: Record<RoleName, string>) => unknown
	const extra = Keypair.random().publicKey()
	const cases: Array<[string, Change, string]> = [
		[
			"an extra vault role holder",
			(f) => f.vault.roles["guardian"]?.push(extra),
			`vault role guardian has ${extra}, which the configuration does not name`,
		],
		[
			"a configured holder missing from a role",
			(f) => (f.oracle.roles["attester"] = []),
			"oracle role attester lacks",
		],
		[
			"a role the deploy never grants",
			(f) => (f.token.roles["upgrader"] = [extra]),
			`share token role upgrader has ${extra}`,
		],
		[
			"another custodian",
			(f) => (f.vault.custodian = extra),
			"the vault's custodian is",
		],
		["another notice", (f) => (f.vault.notice = 1n), "the vault's notice is"],
		[
			"another minimum epoch duration",
			(f) => (f.vault.minEpochDuration = undefined),
			"the vault's minimum epoch duration is unset",
		],
		[
			"a deposit cap",
			(f) => (f.vault.depositCap = 0n),
			'the vault\'s deposit cap is "0"',
		],
		[
			"another wind-down delay",
			(f) => (f.vault.windDownDelay = 1n),
			"the vault's wind-down delay is",
		],
		[
			"a wind-down proposed",
			(f) => (f.vault.windDownProposed = true),
			"the vault has a wind-down proposed",
		],
		["a paused vault", (f) => (f.vault.paused = true), "the vault is paused"],
		[
			"another oracle binding",
			(f) => (f.vault.oracle = extra),
			"the vault's oracle is",
		],
		[
			"another oracle configuration",
			(f) => (f.oracle.config = { ...f.oracle.config, cooldown_secs: 1 }),
			"the oracle's configuration is",
		],
		[
			"a report the deploy never posts",
			(f) => (f.oracle.report = REPORT),
			"the oracle holds a report",
		],
		[
			"a cleared report",
			(f) => (f.oracle.cleared = CLEARED),
			"the oracle keeps a cleared report",
		],
		[
			"shares outstanding",
			(f) => (f.token.totalSupply = 1n),
			"the share supply is",
		],
		[
			"a frozen named address",
			(f) => f.token.frozen.push(extra),
			`the share token has ${extra} frozen`,
		],
		[
			"another identity verifier on the token",
			(f) => (f.token.identityVerifier = extra),
			"the share token's identity verifier is",
		],
		[
			"a compliance module",
			(f) => (f.compliance.modules.Transferred = [extra]),
			"compliance's Transferred modules are",
		],
		[
			"another linked token",
			(f) => f.compliance.linkedTokens.push(extra),
			"compliance's linked tokens are",
		],
		[
			"another trusted issuer",
			(f) => f.topics.issuers.push(extra),
			"the trusted issuers are",
		],
		[
			"another required topic",
			(f) => f.topics.topics.push(2),
			"the required claim topics are",
		],
		[
			"another registry verifier",
			(f) => (f.registry.verifier = extra),
			"the identity registry's verifier is",
		],
		[
			"an extra protocol address",
			(f) => f.verifier.protocolAddresses.push(extra),
			"the identity verifier's protocol addresses are",
		],
		[
			"a timelocked change waiting",
			(f) => (f.token.pendingChanges = 1),
			"the share token has 1 timelocked change(s) waiting",
		],
		[
			"the owner holding the vault's treasury role",
			(f) => f.vault.roles["treasury"]?.push(owner),
			"the owner holds the vault's treasury role",
		],
	]

	it.each(cases)(
		"refuses %s before the first close, saying the owner can correct it",
		async (_, change, message) => {
			const { run, handed, setFacts, roles, state } = runWith(leftOpen)
			setFacts((facts) => change(facts, roles))

			const refused = runHandover(run)

			await expect(refused).rejects.toThrow(message)
			await expect(refused).rejects.toThrow(
				"setup still open: the owner, as admin, corrects these directly",
			)
			expect(actionsOf(handed)).toEqual(
				GOVERNED.map((name) => `accept ${name}`),
			)
			for (const name of GOVERNED)
				expect(state.contracts[name].setupOpen).toBe(true)
		},
	)

	it("tells the feed's waiting change apart from its binding", async () => {
		const { run, setFacts } = runWith(leftOpen)
		setFacts((facts) => (facts.feed.pendingChanges = 1))

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow(
			"sep40_feed (not handed over; the vault's governance cancels a waiting change):",
		)
		await expect(refused).rejects.not.toThrow("deployed again")
	})

	it("names the feed's own remedy: it is never handed over", async () => {
		const { run, setFacts } = runWith(leftOpen)
		setFacts((facts) => (facts.feed.vault = extra))

		await expect(runHandover(run)).rejects.toThrow(
			"sep40_feed (not handed over; a feed bound to another vault cannot be corrected, since its vault is fixed when it is made: it must be deployed again, and npm run deploy:feed refuses mainnet, so on mainnet that means deploying the whole set again):\n    - the SEP-40 feed's vault is",
		)
	})

	it("on a re-run after some closes, names the remedy by each contract's own setup", async () => {
		const { run, setFacts } = runWith(() =>
			stateOf((name) => (name === "nav_oracle" ? closed() : accepted())),
		)
		setFacts((facts) => {
			facts.oracle.config = { ...facts.oracle.config, cooldown_secs: 1 }
			facts.vault.custodian = extra
		})

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow(
			"nav_oracle (setup closed: these can only be corrected through the timelock):\n    - the oracle's configuration is",
		)
		await expect(refused).rejects.toThrow(
			"async_vault (setup still open: the owner, as admin, corrects these directly):\n    - the vault's custodian is",
		)
	})

	it("names a setup key left in a role", async () => {
		const { run, setFacts, governance } = runWith(leftOpen)
		setFacts((facts) =>
			facts.oracle.roles["attester"]?.push(governance.publicKey()),
		)

		await expect(runHandover(run)).rejects.toThrow(
			`oracle role attester has the setup key ${governance.publicKey()}`,
		)
	})

	it("continues on a re-run once the owner has corrected the chain", async () => {
		const { run, handed, setFacts } = runWith(leftOpen)
		setFacts((facts) => facts.vault.roles["guardian"]?.push(extra))
		await expect(runHandover(run)).rejects.toThrow("vault role guardian")

		setFacts(() => undefined)
		await runHandover(run)

		expect(actionsOf(handed)).toEqual([
			...GOVERNED.map((name) => `accept ${name}`),
			...OTHER_SIX.map((name) => `close ${name}`),
			"close async_vault",
		])
	})

	it("compares again after the last close, and holds the merges back on a difference", async () => {
		const { run, sent, setFacts, state } = runWith(leftOpen, () => ({}))
		const sign = run.present
		run.present = async (tx) => {
			await sign(tx)
			if (!state.contracts.async_vault.setupOpen)
				setFacts((facts) => (facts.vault.custodian = extra))
		}

		await expect(runHandover(run)).rejects.toThrow(
			"setup closed: these can only be corrected through the timelock",
		)
		expect(sent.some((line) => line.startsWith("merge"))).toBe(false)
	})
})

describe("an oracle record the owner cannot undo", () => {
	const extra = Keypair.random().publicKey()
	const reportFlag = "100000000000000@1796155961"
	const clearedFlag = "100000000000000@1796156200"

	it.each([
		[
			"a report",
			(f: SetFacts) => (f.oracle.report = REPORT),
			[
				"the oracle holds a report, though the deploy leaves none: nav_per_share 100000000000000 (1.00000000000000 per share), accepted at 1796155961 (2026-12-01T",
				"expires at 1796159561 (",
				"Until it expires at 1796159561 (",
				"it keeps the oracle's feed valid. It never prices an epoch",
				"The SEP-40 feed already shows this price to its readers, as it does whenever the oracle is valid and no wind-down is active.",
				"What waits for the vault's setup to close is deposits: once it closes, they open while the feed is valid.",
				"let the report expire before signing the vault's last close",
				"After it expires, what remains is the tie to the caps",
				"From then on the cost is time, not funds.",
				"The owner cannot undo this: clearing a report leaves a cleared mark",
				"the next report must come at least cooldown_secs after this one and stay within the deviation caps",
				`run the hand-over again with --accept-report ${reportFlag}`,
			],
		],
		[
			"a cleared mark",
			(f: SetFacts) => (f.oracle.cleared = CLEARED),
			[
				"the oracle keeps a cleared report, though the deploy leaves none: nav_per_share 100000000000000 (1.00000000000000 per share), cleared at 1796156200 (",
				"The owner cannot undo this: only a new report removes the mark",
				"the next report waits from the clear",
				`run the hand-over again with --accept-cleared ${clearedFlag}`,
			],
		],
	])(
		"refuses %s without an acknowledgment, printing its values and the option",
		async (_, change, messages) => {
			const { run, setFacts } = runWith(leftOpen)
			setFacts(change)

			const refused = runHandover(run)

			for (const message of messages)
				await expect(refused).rejects.toThrow(message)
		},
	)

	it("names an unknown cleared price as unknown, in the text and the option", async () => {
		const { run, setFacts } = runWith(leftOpen)
		setFacts((f) => (f.oracle.cleared = { ...CLEARED, navPerShare: undefined }))

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow("an unknown price, cleared at")
		await expect(refused).rejects.toThrow("--accept-cleared unknown@1796156200")
	})

	it.each([
		[
			"a report",
			(f: SetFacts) => (f.oracle.report = REPORT),
			{ report: reportFlag },
		],
		[
			"a cleared mark",
			(f: SetFacts) => (f.oracle.cleared = CLEARED),
			{ cleared: clearedFlag },
		],
	])(
		"with the matching acknowledgment, %s passes both comparisons and the hand-over finishes",
		async (_, change, acknowledged) => {
			const { run, setFacts, sent, log } = runWith(leftOpen, () => ({
				acknowledged,
			}))
			setFacts(change)

			await runHandover(run)

			expect(sent.filter((line) => line.startsWith("merge"))).toHaveLength(2)
			expect(
				log.filter((line) => line.includes("is accepted as acknowledged")),
			).toHaveLength(2)
		},
	)

	it.each([
		[
			"a report with another accepted-at time",
			(f: SetFacts) =>
				(f.oracle.report = { ...REPORT, acceptedAt: REPORT.acceptedAt + 1n }),
			{ report: reportFlag },
			"--accept-report 100000000000000@1796155962",
		],
		[
			"a report at another price",
			(f: SetFacts) => (f.oracle.report = { ...REPORT, navPerShare: 2n }),
			{ report: reportFlag },
			"--accept-report 2@1796155961",
		],
		[
			"a cleared mark at another time",
			(f: SetFacts) => (f.oracle.cleared = { ...CLEARED, clearedAt: 1n }),
			{ cleared: clearedFlag },
			"--accept-cleared 100000000000000@1",
		],
		[
			"a cleared mark when only the report was acknowledged",
			(f: SetFacts) => (f.oracle.cleared = CLEARED),
			{ report: clearedFlag },
			`--accept-cleared ${clearedFlag}`,
		],
	])(
		"refuses %s than the one acknowledged",
		async (_, change, acknowledged, option) => {
			const { run, setFacts, handed } = runWith(leftOpen, () => ({
				acknowledged,
			}))
			setFacts(change)

			await expect(runHandover(run)).rejects.toThrow(option)
			expect(actionsOf(handed)).toEqual(
				GOVERNED.map((name) => `accept ${name}`),
			)
		},
	)

	it.each([
		[
			"a report",
			(f: SetFacts) => (f.oracle.report = REPORT),
			{ report: reportFlag },
		],
		[
			"a cleared mark",
			(f: SetFacts) => (f.oracle.cleared = CLEARED),
			{ cleared: clearedFlag },
		],
	])(
		"an acknowledgment of %s hides no other difference",
		async (_, change, acknowledged) => {
			const { run, setFacts } = runWith(leftOpen, () => ({ acknowledged }))
			setFacts((f) => {
				change(f)
				f.vault.roles["guardian"]?.push(extra)
				f.vault.custodian = extra
				f.oracle.paused = true
				f.verifier.protocolAddresses.push(extra)
			})

			const refused = runHandover(run)

			await expect(refused).rejects.toThrow("vault role guardian has")
			await expect(refused).rejects.toThrow("the vault's custodian is")
			await expect(refused).rejects.toThrow("the oracle's NAV is paused")
			await expect(refused).rejects.toThrow(
				"the identity verifier's protocol addresses are",
			)
			await expect(refused).rejects.not.toThrow("the oracle holds a report")
			await expect(refused).rejects.not.toThrow(
				"the oracle keeps a cleared report",
			)
		},
	)

	it.each([
		[
			"a report",
			(f: SetFacts) => (f.oracle.report = REPORT),
			{ report: reportFlag },
			"the oracle holds a report",
		],
		[
			"a cleared mark",
			(f: SetFacts) => (f.oracle.cleared = CLEARED),
			{ cleared: clearedFlag },
			"the oracle keeps a cleared report",
		],
	])(
		"the second comparison honours the acknowledgment of %s and nothing wider",
		async (_, change, acknowledged, hidden) => {
			const { run, sent, setFacts, state } = runWith(leftOpen, () => ({
				acknowledged,
			}))
			setFacts(change)
			const sign = run.present
			run.present = async (tx) => {
				await sign(tx)
				if (!state.contracts.async_vault.setupOpen)
					setFacts((f) => (f.vault.custodian = extra))
			}

			const refused = runHandover(run)

			await expect(refused).rejects.toThrow(
				"setup closed: these can only be corrected through the timelock",
			)
			await expect(refused).rejects.toThrow("the vault's custodian is")
			await expect(refused).rejects.not.toThrow(hidden)
			expect(sent.some((line) => line.startsWith("merge"))).toBe(false)
		},
	)

	it.each([
		["the configured attester", "attester", "the configured attester;", false],
		["a setup key", "setup", "a setup key;", true],
		[
			"a stranger",
			"stranger",
			"neither the configured attester nor a setup key;",
			true,
		],
	] as const)(
		"names the report's poster when it is %s, with the proof",
		async (_, kind, standing, warned) => {
			const fixture = runWith(leftOpen)
			const poster =
				kind === "attester"
					? fixture.roles.attester
					: kind === "setup"
						? fixture.governance.publicKey()
						: extra
			fixture.setFacts((f) => {
				f.oracle.report = REPORT
				f.oracle.poster = { account: poster, ledger: 42 }
			})

			const message = await runHandover(fixture.run).then(
				() => "",
				(error: unknown) => (error instanceof Error ? error.message : ""),
			)

			expect(message).toContain(`Posted by ${poster} at ledger 42: ${standing}`)
			expect(message).toContain(
				`proof hash ${"ab".repeat(32)}, proof URI ipfs://proof`,
			)
			const warning = `This report was not posted by the configured attester ${fixture.roles.attester}.`
			if (warned) {
				expect(message).toContain(warning)
				expect(message.indexOf(warning)).toBeLessThan(
					message.indexOf("--accept-report"),
				)
			} else expect(message).not.toContain("was not posted by")
		},
	)

	it("says the poster is unknown and why, and labels the current holder as only that", async () => {
		const { run, setFacts } = runWith(leftOpen)
		setFacts((f) => {
			f.oracle.report = REPORT
			f.oracle.poster = {
				unknown:
					"no nav_attested event from ledger 1 to the latest ledger carries this report's price, expiry and proof hash",
			}
		})

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow(
			"Who posted it is unknown: no nav_attested event from ledger 1",
		)
		await expect(refused).rejects.toThrow(
			"For reference only, not as the poster: the attester role is held now by",
		)
		await expect(refused).rejects.not.toThrow("Posted by")
	})

	it("says the clear names no account, and the caps' cost in time", async () => {
		const { run, setFacts } = runWith(leftOpen)
		setFacts((f) => (f.oracle.cleared = CLEARED))

		const refused = runHandover(run)

		await expect(refused).rejects.toThrow(
			"Who cleared it cannot be read: the clear's event (latest_cleared) carries no account",
		)
		await expect(refused).rejects.toThrow("The cost is time, not funds.")
	})

	it("reads the options as <price>@<time> and refuses anything else", () => {
		expect(
			acknowledgedFrom([
				"--accept-report",
				reportFlag,
				"--accept-cleared",
				"unknown@1796156200",
			]),
		).toEqual({ report: reportFlag, cleared: "unknown@1796156200" })
		expect(acknowledgedFrom([])).toEqual({})
		for (const bad of ["1.0@1", "all", "", "1@", "unknown@1"])
			expect(() => acknowledgedFrom(["--accept-report", bad])).toThrow(
				"--accept-report takes the values the refusal printed",
			)
	})
})
