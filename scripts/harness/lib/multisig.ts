import { existsSync, realpathSync } from "node:fs"
import { resolve } from "node:path"

import {
	BASE_FEE,
	Keypair,
	Operation,
	StrKey,
	TransactionBuilder,
	type Transaction,
	type rpc,
	type xdr,
} from "@stellar/stellar-sdk"

import { fund, submit } from "./accounts.js"
import { classicAmount } from "./balances.js"
import { accountEntry, type MainnetConfig } from "./mainnet.js"
import { type Network } from "./network.js"

export const AUTHORITIES = [
	"governance",
	"guardian",
	"treasury",
	"attester",
	"compliance",
	"compliance-backup",
] as const
export type Authority = (typeof AUTHORITIES)[number]

export const MAX_SIGNERS = 20
const STROOPS_PER_XLM = 10_000_000n
const RESERVE_STROOPS = STROOPS_PER_XLM / 2n

export interface Signer {
	address: string
	weight: number
}

export interface AccountPolicy {
	masterWeight: number
	low: number
	medium: number
	high: number
	signers: Signer[]
}

export interface AuthorityEntry {
	account: string
	signers: Signer[]
	thresholds: { low: number; medium: number; high: number }
}

export type MultisigFile = Partial<Record<Authority, AuthorityEntry>>

export type MultisigServer = Pick<
	rpc.Server,
	"getAccount" | "getLedgerEntries" | "sendTransaction" | "pollTransaction"
>

type PolicyClass = "governance" | "guardian" | "others"

const classOf = (authority: Authority): PolicyClass =>
	authority === "governance" || authority === "guardian" ? authority : "others"

const sum = (weights: readonly number[]): number =>
	weights.reduce((total, weight) => total + weight, 0)

// Links and a case-blind disk give the same file more than one spelling.
const isSameFile = (a: string, b: string): boolean =>
	resolve(a) === resolve(b) ||
	(existsSync(a) &&
		existsSync(b) &&
		realpathSync.native(a) === realpathSync.native(b))

export function rolesFileFor(
	network: Network["name"],
	given: string | undefined,
	mainnetFile: string,
): string {
	if (network === "mainnet") return given ?? mainnetFile
	if (given === undefined || isSameFile(given, mainnetFile))
		throw new Error(
			`on ${network}, name a roles file of its own with --config: mainnet.json holds the mainnet addresses`,
		)
	return given
}

export function addressOf(config: MainnetConfig, authority: Authority): string {
	return authority === "governance" ? config.owner : config.roles[authority]
}

export function policyProblems(
	authority: Authority,
	policy: AccountPolicy,
	setupKeys: readonly string[],
): string[] {
	const { masterWeight, low, medium, high, signers } = policy
	if (signers.length === 0)
		return [
			masterWeight === 0
				? `${authority}: locked out: no signer and the master key has weight 0`
				: `${authority}: not a multisig: only the master key signs`,
		]
	const problems: string[] = []
	const weights = signers.map((signer) => signer.weight)
	const signerTotal = sum(weights)
	if (masterWeight > 0)
		problems.push(`the master key has weight ${masterWeight}: set it to 0`)
	if (signerTotal - Math.max(0, ...weights) < high)
		problems.push(
			`losing the heaviest key leaves less weight than the high threshold ${high}`,
		)
	if (medium < 1 || medium > signerTotal)
		problems.push(
			`the medium threshold ${medium} cannot be reached: the signers weigh ${signerTotal}`,
		)
	if (low !== medium)
		problems.push(
			`the low threshold ${low} is not the medium threshold ${medium}`,
		)
	const kind = classOf(authority)
	if (kind === "guardian") {
		if (medium !== 1)
			problems.push(
				`guardian needs medium 1, found ${medium}: one key must act alone`,
			)
		if (high * 2 <= signerTotal)
			problems.push(
				`guardian needs a high threshold above half the signer weight ${signerTotal}, found ${high}`,
			)
	} else {
		if (kind === "governance" && medium !== high)
			problems.push(
				`governance needs medium = high, found ${medium} and ${high}`,
			)
		else if (high < medium)
			problems.push(
				`the high threshold ${high} is below the medium threshold ${medium}: high must be at least medium, or fewer keys than medium can rewrite the signers`,
			)
		if (medium * 2 <= signerTotal)
			problems.push(
				`the medium threshold ${medium} is not a majority of the signer weight ${signerTotal}`,
			)
	}
	for (const signer of signers) {
		if (!StrKey.isValidEd25519PublicKey(signer.address))
			problems.push(
				`signer ${signer.address} is not an ed25519 public key: only G... signers are allowed`,
			)
		if (setupKeys.includes(signer.address))
			problems.push(`${signer.address} is a setup key and a signer`)
	}
	return problems.map((problem) => `${authority}: ${problem}`)
}

export function sharedAddressProblems(
	addresses: Partial<Record<Authority, string>>,
): string[] {
	const problems: string[] = []
	for (const [at, first] of AUTHORITIES.entries()) {
		for (const second of AUTHORITIES.slice(at + 1)) {
			const address = addresses[first]
			if (
				address !== undefined &&
				StrKey.isValidEd25519PublicKey(address) &&
				address === addresses[second] &&
				classOf(first) !== classOf(second)
			)
				problems.push(
					`${first} and ${second} share ${address} but need different policies: give each its own account`,
				)
		}
	}
	return problems
}

export async function readPolicy(
	server: Pick<MultisigServer, "getLedgerEntries">,
	address: string,
): Promise<AccountPolicy | undefined> {
	const entry = await accountEntry(server, address)
	if (entry === undefined) return undefined
	const thresholds = entry.thresholds()
	const at = (index: number): number => thresholds[index] ?? 0
	return {
		masterWeight: at(0),
		low: at(1),
		medium: at(2),
		high: at(3),
		signers: entry.signers().map((signer) => ({
			address: signerKeyText(signer.key()),
			weight: signer.weight(),
		})),
	}
}

function signerKeyText(key: xdr.SignerKey): string {
	switch (key.switch().name) {
		case "signerKeyTypeEd25519":
			return StrKey.encodeEd25519PublicKey(key.ed25519())
		case "signerKeyTypePreAuthTx":
			return StrKey.encodePreAuthTx(key.preAuthTx())
		case "signerKeyTypeHashX":
			return StrKey.encodeSha256Hash(key.hashX())
		default:
			return key.toXDR("base64")
	}
}

export function describePolicy(policy: AccountPolicy): string[] {
	const { masterWeight, low, medium, high, signers } = policy
	return [
		`thresholds: low ${low}, medium ${medium}, high ${high}; master key weight ${masterWeight}`,
		...signers.map(
			(signer) => `signer ${signer.address} weight ${signer.weight}`,
		),
	]
}

export interface Verified {
	lines: string[]
	problems: string[]
}

/** Reads every authority's account and checks it against its policy; writes nothing. */
export async function verifyAuthorities(
	net: Pick<Network, "name">,
	server: Pick<MultisigServer, "getLedgerEntries">,
	config: MainnetConfig,
	setupKeys: readonly string[],
	authorities: readonly Authority[] = AUTHORITIES,
): Promise<Verified> {
	const lines: string[] = []
	const problems: string[] = []
	const addresses: Partial<Record<Authority, string>> = {}
	for (const authority of authorities) {
		const address = addressOf(config, authority)
		addresses[authority] = address
		lines.push(`${authority} ${address}`.trimEnd())
		const policy = StrKey.isValidEd25519PublicKey(address)
			? await readPolicy(server, address)
			: undefined
		if (policy === undefined) {
			problems.push(
				`${authority}:${address === "" ? "" : ` ${address}`} is not an account that exists on ${net.name}`,
			)
			continue
		}
		lines.push(...describePolicy(policy).map((line) => `  ${line}`))
		problems.push(...policyProblems(authority, policy, setupKeys))
	}
	problems.push(...sharedAddressProblems(addresses))
	return { lines, problems }
}

const isWeight = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255

function signersProblems(authority: string, raw: unknown, account: string) {
	if (!Array.isArray(raw) || raw.length === 0)
		return [`${authority}.signers is not a list of signers`]
	const problems: string[] = []
	if (raw.length > MAX_SIGNERS)
		problems.push(`${authority}.signers has more than ${MAX_SIGNERS} signers`)
	const seen = new Set<string>()
	for (const item of raw as Partial<Signer>[]) {
		const { address, weight } = item ?? {}
		if (typeof address !== "string" || !StrKey.isValidEd25519PublicKey(address))
			problems.push(
				`${authority}.signers has an entry that is not a G... address`,
			)
		else if (seen.has(address))
			problems.push(`${authority}.signers names ${address} twice`)
		else if (address === account)
			problems.push(`${authority}.signers names the account itself`)
		if (typeof address === "string") seen.add(address)
		if (!isWeight(weight) || weight < 1)
			problems.push(
				`${authority}.signers weight of ${String(address)} is not 1 to 255`,
			)
	}
	return problems
}

function entryProblems(authority: string, raw: unknown) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		return [
			`${authority} is not an object with account, signers and thresholds`,
		]
	const { account, signers, thresholds } = raw as Partial<AuthorityEntry>
	const accountText = typeof account === "string" ? account : ""
	const problems: string[] = []
	if (accountText !== "create" && !StrKey.isValidEd25519PublicKey(accountText))
		problems.push(`${authority}.account is neither a G... address nor "create"`)
	problems.push(...signersProblems(authority, signers, accountText))
	for (const level of ["low", "medium", "high"] as const) {
		if (!isWeight(thresholds?.[level]))
			problems.push(
				`${authority}.thresholds.${level} is not a number from 0 to 255`,
			)
	}
	return problems
}

function duplicateAccountProblems(file: MultisigFile): string[] {
	const problems: string[] = []
	const named = AUTHORITIES.flatMap((authority) => {
		const account = file[authority]?.account
		return typeof account === "string" &&
			StrKey.isValidEd25519PublicKey(account)
			? [{ authority, account }]
			: []
	})
	for (const [at, first] of named.entries())
		for (const second of named.slice(at + 1))
			if (first.account === second.account)
				problems.push(
					`${first.authority} and ${second.authority} name the same account ${first.account}: give each its own, or the second send fails once the first removes the master key`,
				)
	return problems
}

export function parseMultisigFile(text: string): MultisigFile {
	let raw: unknown
	try {
		raw = JSON.parse(text)
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error)
		throw new Error(`the multisig file is not JSON: ${reason}`)
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new Error("the multisig file is not an object of authorities")
	const entries = Object.entries(raw as Record<string, unknown>)
	const problems: string[] = []
	for (const [name, entry] of entries) {
		if (!AUTHORITIES.includes(name as Authority))
			problems.push(
				`${name} is not an authority: expected ${AUTHORITIES.join(", ")}`,
			)
		else problems.push(...entryProblems(name, entry))
	}
	if (entries.length === 0)
		problems.push("the multisig file names no authority")
	problems.push(...duplicateAccountProblems(raw as MultisigFile))
	if (problems.length > 0)
		throw new Error(
			`the multisig file is not usable:\n  ${problems.join("\n  ")}`,
		)
	return raw as MultisigFile
}

type SetOptionsParams = Parameters<typeof Operation.setOptions>[0]

interface Plan {
	authority: Authority
	entry: AuthorityEntry
	address: string | undefined
	before: AccountPolicy | undefined
	after: AccountPolicy
	changes: SetOptionsParams[]
}

function planOf(
	authority: Authority,
	entry: AuthorityEntry,
	address: string | undefined,
	before: AccountPolicy | undefined,
): { plan: Plan; problems: string[] } {
	const current = before?.signers ?? []
	const problems = current
		.filter(
			(signer) =>
				!entry.signers.some(({ address }) => address === signer.address),
		)
		.map(
			(signer) =>
				`${authority}: the account has signer ${signer.address} the file does not name: apply never removes a signer, so name it or remove it by hand`,
		)
	const changes: SetOptionsParams[] = entry.signers
		.filter(
			({ address, weight }) =>
				current.find((signer) => signer.address === address)?.weight !== weight,
		)
		.map(({ address, weight }) => ({
			signer: { ed25519PublicKey: address, weight },
		}))
	const { low, medium, high } = entry.thresholds
	const after: AccountPolicy = {
		masterWeight: 0,
		low,
		medium,
		high,
		signers: entry.signers,
	}
	const unchanged =
		before !== undefined &&
		changes.length === 0 &&
		before.masterWeight === 0 &&
		before.low === low &&
		before.medium === medium &&
		before.high === high
	if (!unchanged)
		changes.push({
			masterWeight: 0,
			lowThreshold: low,
			medThreshold: medium,
			highThreshold: high,
		})
	return {
		plan: { authority, entry, address, before, after, changes },
		problems,
	}
}

export interface ApplyRun {
	net: Network
	server: MultisigServer
	config: MainnetConfig
	file: MultisigFile
	setupKeys: readonly string[]
	deployed: boolean
	send: boolean
	env: Record<string, string | undefined>
	confirm: () => void
	saveAddress: (authority: Authority, address: string) => void
	log: (line: string) => void
}

async function gatherPlans(
	run: ApplyRun,
): Promise<{ plans: Plan[]; problems: string[] }> {
	const { server, config, file, setupKeys, deployed } = run
	const plans: Plan[] = []
	const problems: string[] = []
	const setupOpen = async () => {
		for (const key of setupKeys)
			if ((await accountEntry(server, key)) !== undefined) return true
		return false
	}
	for (const authority of AUTHORITIES) {
		const entry = file[authority]
		if (entry === undefined) continue
		if (entry.account === "create") {
			if (deployed)
				problems.push(
					`${authority}: "create" only runs before a deploy, and a deploy record exists: name the account`,
				)
			const named = addressOf(config, authority)
			if (
				StrKey.isValidEd25519PublicKey(named) &&
				(await readPolicy(server, named)) !== undefined
			)
				problems.push(
					`${authority}: "create" but the configuration already names ${named}, an account on ${run.net.name}: name it in the multisig file instead, or remove it from the configuration to create a new one`,
				)
			const planned = planOf(authority, entry, undefined, undefined)
			plans.push(planned.plan)
			continue
		}
		if (entry.account !== addressOf(config, authority))
			problems.push(
				`${authority}: the file names ${entry.account} but the configuration names ${addressOf(config, authority)}: make them agree`,
			)
		if (authority === "governance" && (await setupOpen()))
			problems.push(
				"governance: a deploy setup account still exists, so the hand-over is not complete: finish it first",
			)
		const before = await readPolicy(server, entry.account)
		if (before === undefined) {
			problems.push(
				`${authority}: ${entry.account} has no account on ${run.net.name}`,
			)
			continue
		}
		const planned = planOf(authority, entry, entry.account, before)
		plans.push(planned.plan)
		problems.push(...planned.problems)
		if (planned.plan.changes.length > 0 && !masterSigns(planned.plan))
			problems.push(
				`${authority}: ${entry.account} is already a multisig: its master key cannot reach the high threshold, so change it with its signers (for example in Stellar Lab)`,
			)
	}
	return { plans, problems }
}

function endStateProblems(run: ApplyRun, plans: readonly Plan[]): string[] {
	const problems: string[] = []
	const addresses: Partial<Record<Authority, string>> = {}
	for (const authority of AUTHORITIES) {
		const address = addressOf(run.config, authority)
		if (StrKey.isValidEd25519PublicKey(address)) addresses[authority] = address
	}
	for (const plan of plans) {
		problems.push(...policyProblems(plan.authority, plan.after, run.setupKeys))
		if (plan.address === undefined) delete addresses[plan.authority]
		else addresses[plan.authority] = plan.address
	}
	return [...problems, ...sharedAddressProblems(addresses)]
}

const xlm = (stroops: bigint): string => classicAmount(stroops)

function startingBalanceOf(plan: Plan): bigint {
	return (
		STROOPS_PER_XLM * 2n + RESERVE_STROOPS * BigInt(plan.entry.signers.length)
	)
}

const addedSigners = (plan: Plan): number =>
	plan.after.signers.length - (plan.before?.signers.length ?? 0)

const usesFaucet = (run: ApplyRun): boolean =>
	run.net.name !== "mainnet" && !run.env["MULTISIG_FUNDER_SECRET"]

function show(run: ApplyRun, plan: Plan): void {
	const { authority, address, before, after } = plan
	run.log(`${authority} ${address ?? "(new account)"}`)
	if (before === undefined) run.log("  before: no account yet")
	else describePolicy(before).forEach((line) => run.log(`  before: ${line}`))
	describePolicy(after).forEach((line) => run.log(`  after:  ${line}`))
	if (address === undefined)
		run.log(
			usesFaucet(run)
				? "  funded by the network's faucet"
				: `  needs ${xlm(startingBalanceOf(plan))} XLM from the funder`,
		)
	else if (plan.changes.length === 0) run.log("  nothing to change")
	else
		run.log(
			`  needs ${xlm(RESERVE_STROOPS * BigInt(addedSigners(plan)))} XLM more reserve, plus the fee`,
		)
}

const secretName = (authority: Authority): string =>
	`MULTISIG_SECRET_${authority.toUpperCase().replaceAll("-", "_")}`

const masterSigns = (plan: Plan): boolean =>
	plan.before !== undefined &&
	plan.before.masterWeight > 0 &&
	plan.before.masterWeight >= plan.before.high

function keypairFrom(variable: string, secret: string): Keypair {
	if (!StrKey.isValidEd25519SecretSeed(secret))
		throw new Error(`${variable} is not a valid Stellar secret key`)
	return Keypair.fromSecret(secret)
}

interface Keys {
	funder: Keypair | undefined
	masters: Map<Authority, Keypair>
}

function keysFor(run: ApplyRun, plans: readonly Plan[]): Keys {
	const missing: string[] = []
	const masters = new Map<Authority, Keypair>()
	let funder: Keypair | undefined
	for (const plan of plans) {
		if (plan.changes.length === 0) continue
		if (plan.address === undefined) {
			const secret = run.env["MULTISIG_FUNDER_SECRET"]
			if (secret !== undefined && secret !== "")
				funder = keypairFrom("MULTISIG_FUNDER_SECRET", secret)
			else if (run.net.name === "mainnet")
				missing.push("MULTISIG_FUNDER_SECRET")
		} else if (masterSigns(plan)) {
			const secret = run.env[secretName(plan.authority)]
			if (secret === undefined || secret === "")
				missing.push(secretName(plan.authority))
			else {
				const master = keypairFrom(secretName(plan.authority), secret)
				if (master.publicKey() !== plan.address)
					throw new Error(
						`${secretName(plan.authority)} is the secret of ${master.publicKey()}, not of ${plan.authority}'s account ${plan.address}`,
					)
				masters.set(plan.authority, master)
			}
		}
	}
	if (missing.length > 0)
		throw new Error(
			`set ${[...new Set(missing)].join(", ")} in the environment (secrets never go in arguments or files): nothing was sent`,
		)
	return { funder, masters }
}

const operationsOf = (plan: Plan, source: string): xdr.Operation[] =>
	plan.changes.map((change) => Operation.setOptions({ ...change, source }))

async function builderFor(
	run: ApplyRun,
	source: string,
	seconds: number,
): Promise<TransactionBuilder> {
	const account = await run.server.getAccount(source)
	return new TransactionBuilder(account, {
		fee: BASE_FEE,
		networkPassphrase: run.net.passphrase,
	}).setTimeout(seconds)
}

async function sendExisting(
	run: ApplyRun,
	plan: Plan,
	address: string,
	master: Keypair,
): Promise<void> {
	const builder = await builderFor(run, address, 60)
	operationsOf(plan, address).forEach((op) => builder.addOperation(op))
	const tx = builder.build()
	tx.sign(master)
	const { txHash } = await submit(run.server, tx)
	run.log(`${plan.authority}: sent ${txHash}`)
}

// A transaction that did not confirm may still land, and a rerun would create a second account.
async function submitCreate(run: ApplyRun, tx: Transaction, address: string) {
	try {
		return await submit(run.server, tx)
	} catch (error) {
		throw new Error(
			`${error instanceof Error ? error.message : String(error)}: check ${address} on chain: if it has the signers, put it in place of "create" in the multisig file and in the roles file before any rerun, or the rerun creates a second account`,
			{ cause: error },
		)
	}
}

async function sendCreate(run: ApplyRun, plan: Plan, funder: Keypair) {
	const created = Keypair.random()
	const builder = await builderFor(run, funder.publicKey(), 60)
	builder.addOperation(
		Operation.createAccount({
			destination: created.publicKey(),
			startingBalance: xlm(startingBalanceOf(plan)),
		}),
	)
	operationsOf(plan, created.publicKey()).forEach((op) =>
		builder.addOperation(op),
	)
	const tx = builder.build()
	tx.sign(funder, created)
	run.log(`${plan.authority}: creating ${created.publicKey()}`)
	const { txHash } = await submitCreate(run, tx, created.publicKey())
	run.log(`${plan.authority}: sent ${txHash}`)
	run.saveAddress(plan.authority, created.publicKey())
	return created.publicKey()
}

async function sendFaucetCreate(run: ApplyRun, plan: Plan) {
	const created = Keypair.random()
	await fund(run.net, run.server, [created])
	const builder = await builderFor(run, created.publicKey(), 60)
	operationsOf(plan, created.publicKey()).forEach((op) =>
		builder.addOperation(op),
	)
	const tx = builder.build()
	tx.sign(created)
	run.log(`${plan.authority}: funded ${created.publicKey()} from the faucet`)
	const { txHash } = await submitCreate(run, tx, created.publicKey())
	run.log(`${plan.authority}: sent ${txHash}`)
	run.saveAddress(plan.authority, created.publicKey())
	return created.publicKey()
}

async function sendPlan(run: ApplyRun, plan: Plan, keys: Keys) {
	if (plan.changes.length === 0) return undefined
	if (plan.address === undefined)
		return keys.funder === undefined
			? sendFaucetCreate(run, plan)
			: sendCreate(run, plan, keys.funder)
	const master = keys.masters.get(plan.authority)
	if (master === undefined) return undefined
	await sendExisting(run, plan, plan.address, master)
	return plan.address
}

function planningNote(plan: Plan): string {
	if (plan.changes.length === 0) return "nothing to send"
	if (plan.address === undefined)
		return "would create the account and set it up"
	return `would be signed with ${secretName(plan.authority)}`
}

/** Plans each authority's setup, refuses what breaks the policy, and sends only with `send`. */
export async function applyMultisig(run: ApplyRun): Promise<void> {
	const { plans, problems } = await gatherPlans(run)
	problems.push(...endStateProblems(run, plans))
	if (problems.length > 0)
		throw new Error(
			`the setup is refused, nothing was sent:\n  ${problems.join("\n  ")}`,
		)
	for (const plan of plans) show(run, plan)
	if (!run.send) {
		for (const plan of plans)
			run.log(`${plan.authority}: ${planningNote(plan)}`)
		run.log("dry run: nothing was sent; add --send to apply")
		return
	}
	if (
		run.net.name === "mainnet" &&
		plans.some((plan) => plan.changes.length > 0)
	)
		run.confirm()
	const keys = keysFor(run, plans)
	const sent: Array<{ authority: Authority; address: string }> = []
	for (const plan of plans) {
		const address = await sendPlan(run, plan, keys)
		if (address !== undefined) sent.push({ authority: plan.authority, address })
	}
	const failures: string[] = []
	for (const { authority, address } of sent) {
		const policy = await readPolicy(run.server, address)
		if (policy === undefined)
			failures.push(`${authority}: ${address} has no account`)
		else failures.push(...policyProblems(authority, policy, run.setupKeys))
	}
	if (failures.length > 0)
		throw new Error(`verify fails after sending:\n  ${failures.join("\n  ")}`)
	if (sent.length > 0) run.log("verify passes for the accounts changed")
}
