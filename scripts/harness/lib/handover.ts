import {
	Address,
	scValToNative,
	StrKey,
	TransactionBuilder,
	type Keypair,
	type Transaction,
} from "@stellar/stellar-sdk"

import { type SetupKeys } from "./accounts.js"
import { classicAmount } from "./balances.js"
import { type ContractName, type WasmName } from "./deployment.js"
import {
	clearedValue,
	differencesByContract,
	reportValue,
	setDifferences,
	type Acknowledged,
	type SetExpectation,
	type SetFacts,
} from "./handover-comparison.js"
import {
	confirmMainnet,
	ownerProblems,
	type HandoverConfig,
	type SetupPublicKeys,
} from "./mainnet.js"
import { type Network } from "./network.js"
import { DAY_LEDGERS } from "./ttl.js"

/** The seven contracts governance administers, in the order they close; the vault last. */
export const GOVERNED = [
	"share_token",
	"claim_topics",
	"identity_registry",
	"identity_verifier",
	"compliance",
	"nav_oracle",
	"async_vault",
] as const

export type GovernedName = (typeof GOVERNED)[number]

const OTHER_SIX = GOVERNED.filter((name) => name !== "async_vault")

/** The vault's `health()` flags a wired vault has true. */
export const WIRING_FLAGS = [
	"token_bound",
	"oracle_bound",
	"sole_token_manager",
	"allowlisted",
	"identity_ready",
	"vault_unfrozen",
	"compliance_bound",
	"compliance_governed",
	"decimals_match",
	"addresses_distinct",
	"custodian_set",
	"feed_answers",
] as const

// Long enough to sign calmly on a hardware wallet, short enough not to linger.
export const OWNER_TX_SECONDS = 30 * 60

// Seven days of ledgers, at about five seconds a ledger.
export const OFFER_LEDGERS = 7 * DAY_LEDGERS

const OWNER_TX_LEDGERS = OWNER_TX_SECONDS / 5

// After a transaction's validity ends, the time its inclusion may still take to show.
const GRACE_MS = 60_000

// An accept or a close costs a small fraction of an XLM; anything near this is wrong.
export const OWNER_FEE_CEILING_STROOPS = 10_000_000n

// A read that fails this many times in a row stops the run; a re-run picks it up.
const READ_ATTEMPTS = 3

// Far more than fourteen owner steps and seven offers, even with offers renewed.
const MAX_STEPS = 64

export interface Offer {
	to: string
	liveUntil: number
}

export interface GovernedState {
	admin: string | undefined
	offer: Offer | undefined
	setupOpen: boolean
}

export interface ChainState {
	ledger: number
	contracts: Record<GovernedName, GovernedState>
}

export type OwnerAction = { kind: "accept" | "close"; contract: GovernedName }

export type HandoverAction =
	{ kind: "offer"; contract: GovernedName } | OwnerAction

function refuse(problem: string): never {
	throw new Error(
		`the hand-over stops: ${problem}. It repairs nothing; settle this contract by hand first.`,
	)
}

/** The next actions from the chain's state, setup key's first; empty when done. */
export function planHandover(
	state: ChainState,
	{ setupKey, owner }: { setupKey: string; owner: string },
): HandoverAction[] {
	const offers: HandoverAction[] = []
	const accepts: HandoverAction[] = []
	const closes: GovernedName[] = []
	for (const name of GOVERNED) {
		const { admin, offer, setupOpen } = state.contracts[name]
		const pending =
			offer !== undefined && offer.liveUntil >= state.ledger ? offer : undefined
		if (admin === undefined) refuse(`${name} has no admin`)
		if (admin !== setupKey && admin !== owner)
			refuse(
				`${name} is administered by ${admin}, neither the setup key nor the owner`,
			)
		if (pending !== undefined && (pending.to !== owner || admin === owner))
			refuse(`${name} has a pending offer to ${pending.to}`)
		if (admin === setupKey) {
			if (!setupOpen)
				refuse(
					`${name} closed its setup under the setup key: only a timelocked Admin change can hand it over now`,
				)
			const lasts =
				pending !== undefined &&
				pending.liveUntil >= state.ledger + OWNER_TX_LEDGERS
			;(lasts ? accepts : offers).push({
				kind: lasts ? "accept" : "offer",
				contract: name,
			})
		} else if (setupOpen) {
			closes.push(name)
		}
	}
	const sixClosed = OTHER_SIX.every(
		(name) =>
			state.contracts[name].admin === owner && !state.contracts[name].setupOpen,
	)
	return [
		...offers,
		...accepts,
		...closes
			.filter((name) => name !== "async_vault" || sixClosed)
			.map((contract): HandoverAction => ({ kind: "close", contract })),
	]
}

export type TxStatus =
	{ kind: "pending" } | { kind: "success" } | { kind: "failed"; result: string }

export interface HandoverChain {
	contracts: Record<GovernedName, string>
	// The passphrase the RPC reports, checked against the configured network.
	passphrase(): Promise<string>
	read(): Promise<ChainState>
	readContract(name: GovernedName): Promise<GovernedState>
	maxEntryTtl(): Promise<number>
	offer(
		signer: Keypair,
		contract: GovernedName,
		to: string,
		liveUntil: number,
	): Promise<void>
	// Built and simulated with the owner as source, never signed here; base64 XDR.
	prepare(
		action: OwnerAction,
		owner: string,
		validSeconds: number,
	): Promise<string>
	status(hash: string): Promise<TxStatus>
	facts(expected: SetExpectation, fromLedger: number): Promise<SetFacts>
	health(): Promise<Record<string, unknown>>
	// Throws when the network cannot answer, so a failure never reads as "gone".
	exists(address: string): Promise<boolean>
	merge(from: Keypair, to: string): Promise<void>
}

/** What the deployment's record says: the keys it was made with, its contracts and code. */
export interface HandoverRecord extends SetupPublicKeys {
	contracts: Record<ContractName, string>
	asset: string
	wasmHashes: Pick<
		Record<WasmName, string>,
		"claim_issuer" | "investor_identity"
	>
	startLedger: number
}

/** An owner transaction as the printed XDR itself says it, decoded. */
export interface DecodedTx {
	source: string
	contractId: string
	fn: string
	args: unknown[]
	fee: bigint
	validUntil: Date
	hash: string
}

/** A transaction checked against what it should call, ready for someone else to sign. */
export interface Signable {
	xdr: string
	hash: string
	validUntil: Date
	description: string
	labLink: string
	cliSign: string
}

export interface HandedOver extends Signable {
	action: OwnerAction
}

export interface HandoverRun {
	net: Network
	argv: readonly string[]
	env: Record<string, string | undefined>
	commit: string
	dryRun: boolean
	deleteKeys: boolean
	// Oracle records the owner cannot undo, accepted by their values.
	acknowledged: Acknowledged
	readConfig: () => HandoverConfig
	readRecord: () => HandoverRecord
	readSetupKeys: () => SetupKeys
	connect: (contracts: Record<ContractName, string>) => HandoverChain
	// Shows one owner transaction; the run then waits for its effect.
	present: (handed: HandedOver) => Promise<void>
	now: () => number
	sleep: (ms: number) => Promise<void>
	pollMs: number
	deleteKeyFile: () => void
	log: (line: string) => void
}

export const labLink = (net: Network, xdr: string): string =>
	`https://lab.stellar.org/transaction/cli-sign?networkPassphrase=${encodeURIComponent(net.passphrase)}&xdr=${encodeURIComponent(xdr)}`

const FUNCTIONS: Record<OwnerAction["kind"], string> = {
	accept: "accept_admin_transfer",
	close: "finish_setup",
}

export function decodeOwnerTransaction(net: Network, xdr: string): DecodedTx {
	const tx = TransactionBuilder.fromXDR(xdr, net.passphrase) as Transaction
	const [operation, ...others] = tx.operations
	if (operation?.type !== "invokeHostFunction" || others.length > 0)
		throw new Error("the prepared transaction is not one contract call")
	const call = operation.func.invokeContract()
	const maxTime = Number(tx.timeBounds?.maxTime ?? 0)
	return {
		source: tx.source,
		contractId: Address.fromScAddress(call.contractAddress()).toString(),
		fn: call.functionName().toString(),
		args: call.args().map((arg) => scValToNative(arg)),
		fee: BigInt(tx.fee),
		validUntil: new Date(maxTime * 1000),
		hash: tx.hash().toString("hex"),
	}
}

// Arguments as text: bytes as hex, numbers that do not fit a double as text, keys in order.
function canonical(value: unknown): string {
	return JSON.stringify(value, (_, v: unknown) => {
		if (typeof v === "bigint") return v.toString()
		const buffer = v as { type?: unknown; data?: unknown }
		if (buffer?.type === "Buffer" && Array.isArray(buffer.data))
			return Buffer.from(buffer.data as number[]).toString("hex")
		if (v !== null && typeof v === "object" && !Array.isArray(v))
			return Object.fromEntries(
				Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
					a.localeCompare(b),
				),
			)
		return v
	})
}

export interface ExpectedCall {
	source: string
	contractId: string
	contractName: string
	fn: string
	args?: unknown[]
	feeCeiling?: bigint
	// Added to a fee refusal: what the caller can do about it.
	ceilingHint?: string
}

/** Decodes the XDR, refuses anything but the expected call or a fee above the ceiling, and describes it. */
export function prepareForSigning(
	net: Network,
	xdr: string,
	expected: ExpectedCall,
): Signable {
	const tx = decodeOwnerTransaction(net, xdr)
	const { contractName, fn } = expected
	if (
		tx.source !== expected.source ||
		tx.contractId !== expected.contractId ||
		tx.fn !== fn ||
		canonical(tx.args) !== canonical(expected.args ?? [])
	)
		throw new Error(
			`the prepared transaction is not ${fn}() on ${contractName} from ${expected.source}: it calls ${tx.fn} on ${tx.contractId} from ${tx.source}`,
		)
	const ceiling = expected.feeCeiling ?? OWNER_FEE_CEILING_STROOPS
	if (tx.fee > ceiling)
		throw new Error(
			`the prepared ${fn} on ${contractName} would pay ${classicAmount(tx.fee)} XLM, above the ${classicAmount(ceiling)} XLM ceiling; it was not printed for signing${expected.ceilingHint === undefined ? "" : `. ${expected.ceilingHint}`}`,
		)
	const args = tx.args.map((arg) => canonical(arg)).join(", ")
	return {
		xdr,
		hash: tx.hash,
		validUntil: tx.validUntil,
		description: `${tx.fn}(${args}) on ${contractName} ${tx.contractId}, from ${tx.source}, fee at most ${classicAmount(tx.fee)} XLM, valid until ${tx.validUntil.toISOString()}`,
		labLink: labLink(net, xdr),
		cliSign: `stellar tx sign --sign-with-ledger --network-passphrase "${net.passphrase}" "${xdr}" | stellar tx send --rpc-url ${net.rpcUrl} --network-passphrase "${net.passphrase}"`,
	}
}

function handedOver(
	run: HandoverRun,
	chain: HandoverChain,
	action: OwnerAction,
	owner: string,
	xdr: string,
): HandedOver {
	return {
		action,
		...prepareForSigning(run.net, xdr, {
			source: owner,
			contractId: chain.contracts[action.contract],
			contractName: action.contract,
			fn: FUNCTIONS[action.kind],
		}),
	}
}

const describeAction = (action: HandoverAction, owner: string): string =>
	action.kind === "offer"
		? `offer ${action.contract} to ${owner}: the setup key signs transfer_admin_role`
		: `${action.kind} ${action.contract}: the owner signs ${FUNCTIONS[action.kind]}`

function effectSeen(
	contract: GovernedState,
	action: OwnerAction,
	owner: string,
) {
	return action.kind === "accept"
		? contract.admin === owner
		: !contract.setupOpen
}

/** How a run waits: its clock, its sleep and how often it polls. */
export interface Pace {
	now: () => number
	sleep: (ms: number) => Promise<void>
	pollMs: number
	log: (line: string) => void
}

export async function retried<T>(
	run: Pace,
	what: string,
	read: () => Promise<T>,
	command = "handover",
): Promise<T> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await read()
		} catch (error) {
			if (attempt === READ_ATTEMPTS) {
				const message = error instanceof Error ? error.message : String(error)
				throw new Error(
					`${what} failed ${READ_ATTEMPTS} times in a row (${message}). Nothing is left half-done: run ${command} again.`,
				)
			}
			await run.sleep(run.pollMs)
		}
	}
}

// Done when the effect shows: a wallet may rebuild what it was shown, changing the hash.
export async function awaitLanding(
	run: Pace,
	status: (hash: string) => Promise<TxStatus>,
	shows: () => Promise<boolean>,
	signable: Pick<Signable, "hash" | "validUntil">,
	what: string,
	command = "handover",
): Promise<void> {
	const { hash } = signable
	const deadline = signable.validUntil.getTime() + GRACE_MS
	const effect = () =>
		retried(run, `reading the effect of ${what}`, shows, command)
	for (;;) {
		// The effect before the status: seen while the printed hash has not landed, it came from another.
		const seen = await effect()
		const landed = await retried(
			run,
			`reading transaction ${hash}`,
			() => status(hash),
			command,
		)
		if (seen) {
			if (landed.kind !== "success")
				run.log(
					`${what} landed under another transaction than the printed ${hash}`,
				)
			return
		}
		if (landed.kind === "failed")
			throw new Error(
				`${what} failed on the network (${landed.result}), transaction ${hash}. Nothing changed: run ${command} again for a fresh one.`,
			)
		if (landed.kind === "success") {
			if (await effect()) return
			throw new Error(
				`transaction ${hash} succeeded, but ${what} does not show its effect: run ${command} again to read the chain afresh`,
			)
		}
		if (run.now() > deadline) {
			throw new Error(
				`${what} was not seen on the network before ${new Date(deadline).toISOString()}, after the transaction ${hash} expired. Nothing is left half-done: run ${command} again for a fresh one.`,
			)
		}
		await run.sleep(run.pollMs)
	}
}

const awaitEffect = (
	run: HandoverRun,
	chain: HandoverChain,
	handed: HandedOver,
	owner: string,
): Promise<void> =>
	awaitLanding(
		run,
		(hash) => chain.status(hash),
		async () =>
			effectSeen(
				await chain.readContract(handed.action.contract),
				handed.action,
				owner,
			),
		handed,
		`${handed.action.kind} ${handed.action.contract}`,
	)

const expectationOf = (
	run: HandoverRun,
	config: HandoverConfig,
	record: HandoverRecord,
): SetExpectation => ({
	contracts: record.contracts,
	asset: record.asset,
	wasmHashes: record.wasmHashes,
	roles: config.roles,
	owner: config.owner,
	setupKeys: [record.deployer, record.governance],
	oracle: run.net.oracle,
	vault: run.net.vault,
})

// Says which acknowledgments matched what the chain holds.
function acceptedRecords(
	facts: SetFacts,
	acknowledged: Acknowledged,
): string[] {
	const { report, cleared } = facts.oracle
	return [
		...(report !== undefined && acknowledged.report === reportValue(report)
			? [
					`the oracle's report ${acknowledged.report} is accepted as acknowledged`,
				]
			: []),
		...(cleared !== undefined && acknowledged.cleared === clearedValue(cleared)
			? [
					`the oracle's cleared mark ${acknowledged.cleared} is accepted as acknowledged`,
				]
			: []),
	]
}

// Before the first close the owner can still correct anything at once; after, only through the timelock.
async function compareWithConfiguration(
	run: HandoverRun,
	chain: HandoverChain,
	expected: SetExpectation,
	record: HandoverRecord,
	state: ChainState,
): Promise<void> {
	const facts = await retried(run, "reading the set's settings", () =>
		chain.facts(expected, record.startLedger),
	)
	const groups = differencesByContract(facts, expected, run.acknowledged)
	if (groups.length === 0) {
		for (const line of acceptedRecords(facts, run.acknowledged)) run.log(line)
		run.log("the chain matches the configuration and the deployment record")
		return
	}
	const feedRemedy = (differences: string[]): string =>
		[
			"not handed over",
			...(differences.some((d) => d.startsWith("the SEP-40 feed's vault is"))
				? [
						"a feed bound to another vault cannot be corrected, since its vault is fixed when it is made: it must be deployed again, and npm run deploy:feed refuses mainnet, so on mainnet that means deploying the whole set again",
					]
				: []),
			...(differences.some((d) => d.includes("timelocked change"))
				? ["the vault's governance cancels a waiting change"]
				: []),
		].join("; ")
	const remedy = (contract: ContractName, differences: string[]): string =>
		contract === "sep40_feed"
			? feedRemedy(differences)
			: state.contracts[contract as GovernedName].setupOpen
				? "setup still open: the owner, as admin, corrects these directly"
				: "setup closed: these can only be corrected through the timelock"
	const listed = groups.map(
		({ contract, differences }) =>
			`  ${contract} (${remedy(contract, differences)}):\n${differences.map((d) => `    - ${d}`).join("\n")}`,
	)
	throw new Error(
		`the chain differs from the configuration and the deployment record:\n${listed.join("\n")}\nAn oracle report or cleared mark cannot be corrected, only accepted by the values shown, with the option printed for it. The hand-over continues, and the merges run, only once the chain matches.`,
	)
}

async function finish(
	run: HandoverRun,
	chain: HandoverChain,
	keys: SetupKeys,
	config: HandoverConfig,
	check: (state: ChainState) => Promise<void>,
): Promise<void> {
	const { log } = run
	const setupAccounts = [
		["governance", keys.governance],
		["deployer", keys.deployer],
	] as const
	const remaining = async () => {
		const left: string[] = []
		for (const [name, key] of setupAccounts)
			if (await chain.exists(key.publicKey())) left.push(name)
		return left
	}
	if ((await remaining()).length === 0) {
		log(
			"both setup accounts are gone from the network: the hand-over is over, so the chain is not compared again",
		)
		return forgetKeys(run)
	}
	const state = await retried(run, "reading the contracts", () => chain.read())
	const pending = GOVERNED.filter((name) => {
		const { offer } = state.contracts[name]
		return offer !== undefined && offer.liveUntil >= state.ledger
	})
	if (pending.length > 0)
		throw new Error(`an offer is still pending on ${pending.join(", ")}`)
	const health = await chain.health()
	const broken = WIRING_FLAGS.filter((flag) => health[flag] !== true)
	if (health["setup_open"] !== false || broken.length > 0) {
		throw new Error(
			`the vault is not wired: ${health["setup_open"] === false ? "" : "setup_open "}${broken.join(", ")}`,
		)
	}
	await check(state)
	log(
		"every contract is under the owner with setup closed, and the vault's health is clean",
	)
	for (const [name, key] of setupAccounts) {
		if (!(await chain.exists(key.publicKey()))) continue
		await chain.merge(key, config.leftoverTo)
		log(`merged the ${name} account into ${config.leftoverTo}`)
	}
	const left = await remaining()
	if (left.length > 0) {
		const problem = `the ${left.join(" and ")} account still exists`
		if (run.deleteKeys) throw new Error(`${problem}, so the key file stays`)
		log(`${problem}: run handover again to merge it`)
		return
	}
	forgetKeys(run)
}

function forgetKeys(run: HandoverRun): void {
	if (run.deleteKeys) {
		run.deleteKeyFile()
		run.log(`deleted .env.keys.${run.net.name}`)
		return
	}
	run.log(
		`both setup accounts are gone and neither administers anything: .env.keys.${run.net.name} can be deleted (run again with --delete-keys)`,
	)
}

/** Hands the seven contracts from the setup key to the owner, one owner transaction at a time. */
export async function runHandover(run: HandoverRun): Promise<void> {
	const { net, log } = run
	if (net.name === "testnet") {
		throw new Error(
			"handover does not run on testnet: testnet deploys close every setup under the harness's governance, which the scenarios sign with",
		)
	}
	if (net.name === "mainnet" && !run.dryRun)
		confirmMainnet(run.argv, run.env, run.commit, "hand-over")
	const config = run.readConfig()
	const record = run.readRecord()
	const problems = ownerProblems(config, record)
	if (!StrKey.isValidEd25519PublicKey(config.leftoverTo))
		problems.push("leftoverTo is not an account address (G...)")
	if (problems.length > 0)
		throw new Error(`the hand-over did not start:\n${problems.join("\n")}`)
	const chain = run.connect(record.contracts)
	const reported = await chain.passphrase()
	if (reported !== net.passphrase)
		throw new Error(
			`the RPC at ${net.rpcUrl} serves "${reported}", not ${net.name}'s "${net.passphrase}": nothing was read or built`,
		)
	if (!(await chain.exists(config.owner)))
		throw new Error(
			`the owner ${config.owner} has no account on ${net.name}: it signs as a transaction source, so it must exist`,
		)
	const roles = { setupKey: record.governance, owner: config.owner }
	const expected = expectationOf(run, config, record)

	if (run.dryRun) {
		const next = planHandover(
			await retried(run, "reading the contracts", () => chain.read()),
			roles,
		)
		log(`dry run of the hand-over on ${net.name}: nothing is signed or sent`)
		log(`owner ${config.owner}; setup key ${record.governance}`)
		for (const action of next) log(describeAction(action, config.owner))
		const facts = await retried(run, "reading the set's settings", () =>
			chain.facts(expected, record.startLedger),
		)
		const differences = setDifferences(facts, expected, run.acknowledged)
		for (const line of acceptedRecords(facts, run.acknowledged)) log(line)
		for (const difference of differences) log(`differs: ${difference}`)
		log(
			next.length === 0
				? "every contract is under the owner with setup closed; next: the health check and the merges"
				: "each step reads the chain again; before the first close and at the end the chain is compared with the configuration",
		)
		return
	}

	// After the merges the key file may be gone, so a later run must say the hand-over is over without it.
	const gone = async (address: string) =>
		!(await retried(run, "reading the setup accounts", () =>
			chain.exists(address),
		))
	if ((await gone(record.governance)) && (await gone(record.deployer))) {
		const state = await retried(run, "reading the contracts", () =>
			chain.read(),
		)
		const notHanded = GOVERNED.filter(
			(name) =>
				state.contracts[name].admin !== config.owner ||
				state.contracts[name].setupOpen,
		)
		if (notHanded.length === 0) {
			log(
				"both setup accounts are gone from the network: the hand-over is over, so the chain is not compared again",
			)
			return forgetKeys(run)
		}
		throw new Error(
			`both setup accounts are gone, but ${notHanded.map((name) => `${name} (admin ${state.contracts[name].admin ?? "none"}, setup ${state.contracts[name].setupOpen ? "open" : "closed"})`).join(", ")} is not under the owner with setup closed. .env.keys.${net.name} was kept: it holds the governance key, and an account with that key can be created again on ${net.name} and funded, then the hand-over run again.`,
		)
	}

	const keys = run.readSetupKeys()
	if (
		keys.governance.publicKey() !== record.governance ||
		keys.deployer.publicKey() !== record.deployer
	)
		throw new Error(
			"the setup keys are not the ones the deployment was made with",
		)

	let compared = false
	for (let step = 0; ; step += 1) {
		if (step === MAX_STEPS)
			throw new Error(`the hand-over did not finish in ${MAX_STEPS} steps`)
		const state = await retried(run, "reading the contracts", () =>
			chain.read(),
		)
		const [next] = planHandover(state, roles)
		if (next === undefined) break
		if (next.kind === "offer") {
			const window = Math.min(OFFER_LEDGERS, (await chain.maxEntryTtl()) - 1)
			const liveUntil = state.ledger + window
			await chain.offer(keys.governance, next.contract, config.owner, liveUntil)
			log(`offered ${next.contract} to the owner until ledger ${liveUntil}`)
			continue
		}
		if (next.kind === "close" && !compared) {
			await compareWithConfiguration(run, chain, expected, record, state)
			compared = true
		}
		const xdr = await chain.prepare(next, config.owner, OWNER_TX_SECONDS)
		const handed = handedOver(run, chain, next, config.owner, xdr)
		await run.present(handed)
		await awaitEffect(run, chain, handed, config.owner)
		log(`${next.kind} ${next.contract}: done`)
	}
	await finish(run, chain, keys, config, (state) =>
		compareWithConfiguration(run, chain, expected, record, state),
	)
}
