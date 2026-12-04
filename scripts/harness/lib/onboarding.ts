import { Keypair, StrKey } from "@stellar/stellar-sdk"

import { type SignedClaim } from "../../../app-lib/clients/identity_registry/dist/index.js"
import { type RoleName } from "./accounts.js"
import {
	keptOf,
	signedClaimOf,
	type ClaimsRecord,
	type KeptClaim,
} from "./claims-record.js"
import { KYC_TOPIC } from "./claims.js"
import { type ContractName } from "./deployment.js"
import {
	awaitLanding,
	OWNER_TX_SECONDS,
	prepareForSigning,
	retried,
	type TxStatus,
} from "./handover.js"
import { confirmMainnet, type SetupPublicKeys } from "./mainnet.js"
import { type Network } from "./network.js"
import { kycClaim } from "./onboard.js"
import { type ForSigning } from "./printout.js"

// A holder may not be at their desk: a week to sign, after which a re-run rebuilds it.
export const ONBOARD_TX_SECONDS = 7 * 24 * 60 * 60

// An onboard costs about 0.17 XLM on mainnet today; this covers rent up to the network's target state size.
export const WALLET_FEE_CEILING_STROOPS = 20_000_000n

/** What the share token's verifier answers for the wallet. */
export type Verdict = "accepted" | "refused" | "fault"

export interface WalletStatus {
	account: string
	exists: boolean
	identity: string | undefined
	verdict: Verdict
	frozen: boolean
	// The end of the kit issuer's KYC claim on the identity, in ledger seconds.
	claimValidUntil: bigint | undefined
	trustline: boolean
}

export type WalletPlan =
	| { kind: "needs-account" }
	| { kind: "frozen" }
	| { kind: "fault" }
	| { kind: "onboard" }
	| { kind: "renew"; reason: "expired" | "not accepted" }
	| { kind: "done" }

export function planWallet(
	status: WalletStatus,
	ledgerTime: bigint,
): WalletPlan {
	if (!status.exists) return { kind: "needs-account" }
	if (status.frozen) return { kind: "frozen" }
	if (status.verdict === "fault") return { kind: "fault" }
	if (status.identity === undefined) return { kind: "onboard" }
	if (status.verdict === "accepted") return { kind: "done" }
	const expired =
		status.claimValidUntil !== undefined && status.claimValidUntil <= ledgerTime
	return { kind: "renew", reason: expired ? "expired" : "not accepted" }
}

export interface OnboardingConfig {
	owner: string
	wallets: string[]
	roles: Record<RoleName, string>
}

// A demonstration wallet holds no authority, so an investor's view never hides a role.
export function walletProblems(
	{ owner, wallets, roles }: OnboardingConfig,
	setup: SetupPublicKeys,
): string[] {
	const problems: string[] = []
	const seen = new Set<string>()
	const named = new Map<string, string>([
		[setup.deployer, "a setup key"],
		[setup.governance, "a setup key"],
		[owner, "the owner"],
		...Object.entries(roles).map(
			([role, address]) => [address, `roles.${role}`] as [string, string],
		),
	])
	for (const wallet of wallets) {
		if (!StrKey.isValidEd25519PublicKey(wallet)) {
			problems.push(
				`wallets: ${wallet || "an empty entry"} is not an account address (G...)`,
			)
			continue
		}
		if (seen.has(wallet)) problems.push(`wallets: ${wallet} is listed twice`)
		seen.add(wallet)
		const holder = named.get(wallet)
		if (holder !== undefined)
			problems.push(`wallets: ${wallet} is ${holder}, which holds authority`)
	}
	return problems
}

/** What the onboarding reads and builds. Nothing here signs or sends a transaction. */
export interface ClaimsChain {
	passphrase(): Promise<string>
	exists(address: string): Promise<boolean>
	keyAllowed(publicKey: Buffer): Promise<boolean>
	prepareAllowKey(
		owner: string,
		publicKey: Buffer,
		validSeconds: number,
	): Promise<string>
	status(hash: string): Promise<TxStatus>
	wallet(account: string): Promise<WalletStatus>
	ledgerTime(): Promise<bigint>
	identityAddress(account: string): Promise<string>
	nonce(identity: string): Promise<number>
	prepareOnboard(
		account: string,
		claims: SignedClaim[],
		validSeconds: number,
	): Promise<string>
	prepareAddClaim(
		account: string,
		identity: string,
		claim: SignedClaim,
		validSeconds: number,
	): Promise<string>
}

/** The deployment record's keys, contracts and deposit asset. */
export interface OnboardingRecord extends SetupPublicKeys {
	contracts: Record<ContractName, string>
	asset: { code: string; issuer: string }
}

export type ToSign = ForSigning

export interface ClaimsRun {
	net: Network
	argv: readonly string[]
	env: Record<string, string | undefined>
	commit: string
	dryRun: boolean
	readConfig: () => OnboardingConfig
	readRecord: () => OnboardingRecord
	readClaims: () => ClaimsRecord
	writeClaims: (record: ClaimsRecord) => void
	// A key that lives for one run, in memory only.
	newKey: () => Keypair
	// Mainnet's by default; a network priced otherwise, such as the local one, names its own.
	walletFeeCeiling?: bigint
	connect: (record: OnboardingRecord) => ClaimsChain
	present: (tx: ToSign) => Promise<void>
	now: () => number
	sleep: (ms: number) => Promise<void>
	pollMs: number
	log: (line: string) => void
}

export const KEY_EXPOSURE: readonly string[] = [
	"What a claim key could do: sign a KYC claim for any wallet, not only the ones listed here. The claim issuer accepts a claim from any key its owner allowed, and onboard needs only the wallet's own signature.",
	"So each key lives for one run: it signs the claims of every listed wallet that needs one, and its secret is dropped before anything is printed or written. It is never in a file, an environment variable, a log or the terminal, and no one can use it again.",
	"Old keys stay allowed on chain and are harmless, since their secret no longer exists. If the claim issuer's owner calls remove_key for one, every claim it signed stops verifying, and those wallets are refused until they hold a claim from another allowed key.",
	"A wallet added later, or a claim that has lapsed, needs a new key in a new run, and the claim issuer's owner signs one more allow_key.",
]

// An identity code or registry whose lifetime fell under 29 days makes the next call that touches an identity pay to extend both.
const EXTEND_FIRST =
	"Run npm run extend, then this command again: when the identity code's or the registry's lifetime has fallen under 29 days, the first call that touches an identity also pays to extend them"

export const WALLET_NOTES: readonly string[] = [
	"Sign and send this before any other transaction from this wallet. Its sequence number was fixed when it was built, so another transaction from the wallet first makes it fail with a bad sequence.",
	"If it fails with a bad sequence, or its week runs out, ask the operator to run claims again: the run rebuilds it from the kept claim, with no key.",
	"Add the trustline to the deposit asset once this has landed.",
]

const dateOf = (seconds: bigint): string =>
	new Date(Number(seconds) * 1000).toISOString()

const claimEnd = (claim: KeptClaim): string => dateOf(BigInt(claim.validUntil))

function describeStatus(status: WalletStatus, plan: WalletPlan): string {
	const facts = [
		status.exists ? "account exists" : "no account",
		status.identity === undefined
			? "no identity"
			: `identity ${status.identity}`,
		{
			accepted: "accepted by the share token's verifier",
			refused: "refused by the share token's verifier",
			fault: "the share token's verifier fails instead of answering",
		}[status.verdict],
		...(status.frozen ? ["frozen on the share token"] : []),
		status.claimValidUntil === undefined
			? "no claim from the kit's issuer"
			: `claim ends ${dateOf(status.claimValidUntil)}`,
		status.trustline
			? "trustline to the deposit asset"
			: "no trustline to the deposit asset",
	]
	const next: Record<WalletPlan["kind"], string> = {
		"needs-account": "its holder creates the account first",
		frozen: "nothing is built while the compliance authority keeps it frozen",
		fault: "nothing is built until the verifier answers",
		onboard: "its holder signs onboard",
		renew: "its holder signs add_claim for a fresh claim",
		done: "onboarded",
	}
	const reason = plan.kind === "renew" ? ` (claim ${plan.reason})` : ""
	return `${status.account}: ${facts.join(", ")}; ${next[plan.kind]}${reason}`
}

const message = (error: unknown): string =>
	error instanceof Error ? error.message : String(error)

interface Pending {
	status: WalletStatus
	plan: Extract<WalletPlan, { kind: "onboard" | "renew" }>
	identity: string
	nonce: number
}

// A kept claim serves until it is on chain, its nonce moves, or it would lapse within a holder's week.
const serves = (
	kept: KeptClaim | undefined,
	wallet: Pending,
	ledgerTime: bigint,
): kept is KeptClaim =>
	kept !== undefined &&
	kept.identity === wallet.identity &&
	kept.nonce === wallet.nonce &&
	BigInt(kept.validUntil) !== wallet.status.claimValidUntil &&
	BigInt(kept.validUntil) > ledgerTime + BigInt(ONBOARD_TX_SECONDS)

/** Makes a key, signs each wallet's claim, and returns only public data; the key goes out of scope here. */
function signWithFreshKey(
	newKey: () => Keypair,
	issuer: string,
	passphrase: string,
	wallets: readonly Pending[],
	ledgerTime: bigint,
	signedAt: string,
): { publicKey: string; claims: Record<string, KeptClaim> } {
	const signer = { issuer, key: newKey(), passphrase }
	const publicKey = signer.key.publicKey()
	const claims: Record<string, KeptClaim> = {}
	for (const wallet of wallets) {
		const claim = kycClaim(signer, wallet.identity, wallet.nonce, ledgerTime)
		claims[wallet.status.account] = keptOf(claim, {
			identity: wallet.identity,
			key: publicKey,
			nonce: wallet.nonce,
			validUntil: claim.data.readBigUInt64BE(8).toString(),
			signedAt,
		})
	}
	return { publicKey, claims }
}

/** Signs the claims that need one with a key made for this run, then prints each wallet's own transaction. */
export async function runClaims(run: ClaimsRun): Promise<void> {
	const { net, log } = run
	if (net.name === "testnet")
		throw new Error(
			"claims does not run on testnet: the testnet seed onboards its wallets with the harness's own keys",
		)
	if (net.name === "mainnet" && !run.dryRun)
		confirmMainnet(run.argv, run.env, run.commit, "onboarding")
	const config = run.readConfig()
	const record = run.readRecord()
	const problems = walletProblems(config, record)
	if (config.wallets.length === 0)
		problems.push("wallets: the configuration lists no wallet")
	if (problems.length > 0)
		throw new Error(`the onboarding did not start:\n${problems.join("\n")}`)
	const chain = run.connect(record)
	const reported = await chain.passphrase()
	if (reported !== net.passphrase)
		throw new Error(
			`the RPC at ${net.rpcUrl} serves "${reported}", not ${net.name}'s "${net.passphrase}": nothing was read or built`,
		)
	const { contracts } = record
	const issuerOwner = config.roles["kyc-provider"]
	const kept = run.readClaims()
	const ledgerTime = await chain.ledgerTime()

	const pending: Pending[] = []
	let unfinished = 0
	for (const account of config.wallets) {
		try {
			const status = await retried(
				run,
				`reading ${account}`,
				() => chain.wallet(account),
				"claims",
			)
			const plan = planWallet(status, ledgerTime)
			log(describeStatus(status, plan))
			if (plan.kind !== "done") unfinished += 1
			if (plan.kind !== "onboard" && plan.kind !== "renew") continue
			const identity = status.identity ?? (await chain.identityAddress(account))
			pending.push({
				status,
				plan,
				identity,
				nonce: await chain.nonce(identity),
			})
		} catch (error) {
			unfinished += 1
			log(`${account}: cannot be read (${message(error)}); the others go on`)
		}
	}
	const rawOf = (publicKey: string) =>
		Keypair.fromPublicKey(publicKey).rawPublicKey()
	// A kept claim serves only while its key is allowed now: no run ever asks to allow an earlier run's key.
	const allowedNow = new Map<string, boolean>()
	const candidates = pending.filter((wallet) =>
		serves(kept.claims[wallet.status.account], wallet, ledgerTime),
	)
	for (const wallet of candidates) {
		const key = kept.claims[wallet.status.account]?.key ?? ""
		if (!allowedNow.has(key))
			allowedNow.set(key, await chain.keyAllowed(rawOf(key)))
		if (allowedNow.get(key) !== true)
			log(
				`${wallet.status.account}: its kept claim is from an earlier key, ${key}, which the claim issuer does not allow now; ${run.dryRun ? "a run would sign" : "this run signs"} a fresh claim with its own new key`,
			)
	}
	const usable = candidates.filter(
		(wallet) =>
			allowedNow.get(kept.claims[wallet.status.account]?.key ?? "") === true,
	)
	const unsigned = pending.filter((wallet) => !usable.includes(wallet))

	if (run.dryRun) {
		log(`dry run of the onboarding on ${net.name}: nothing is signed or sent`)
		for (const wallet of pending) {
			const claim = kept.claims[wallet.status.account]
			log(
				usable.includes(wallet) && claim !== undefined
					? `${wallet.status.account}: has a kept claim from ${claim.key}, allowed now, ending ${claimEnd(claim)}`
					: `${wallet.status.account}: needs a new claim`,
			)
		}
		if (unsigned.length > 0)
			log(
				`a run would make one key for ${unsigned.length} claim(s), and the claim issuer's owner ${issuerOwner} would sign its allow_key`,
			)
		for (const line of KEY_EXPOSURE) log(line)
		return
	}

	if (unsigned.length > 0) {
		const signedAt = new Date(run.now()).toISOString()
		const made = signWithFreshKey(
			run.newKey,
			contracts.claim_issuer,
			net.passphrase,
			unsigned,
			ledgerTime,
			signedAt,
		)
		kept.keys.push({ publicKey: made.publicKey, madeAt: signedAt })
		Object.assign(kept.claims, made.claims)
		run.writeClaims(kept)
		log(
			`made the claim key ${made.publicKey}, signed ${unsigned.length} claim(s) with it, and dropped its secret`,
		)
		for (const line of KEY_EXPOSURE) log(line)

		const raw = rawOf(made.publicKey)
		if (!(await chain.exists(issuerOwner)))
			throw new Error(
				`the claim issuer's owner ${issuerOwner} has no account on ${net.name}: it signs allow_key as the transaction source`,
			)
		const xdr = await chain.prepareAllowKey(issuerOwner, raw, OWNER_TX_SECONDS)
		const signable = prepareForSigning(net, xdr, {
			source: issuerOwner,
			contractId: contracts.claim_issuer,
			contractName: "claim_issuer",
			fn: "allow_key",
			args: [raw, contracts.claim_topics, KYC_TOPIC],
		})
		await run.present({
			...signable,
			signer: issuerOwner,
			what: `the claim issuer's owner allows the claim key ${made.publicKey}, made in this run`,
			notes: [],
		})
		await awaitLanding(
			run,
			(hash) => chain.status(hash),
			() => chain.keyAllowed(raw),
			signable,
			"allow_key",
			"claims",
		)
		log(`the claim key ${made.publicKey} is allowed`)
	}

	for (const wallet of pending) {
		const { account } = wallet.status
		const claim = kept.claims[account]
		if (claim === undefined) continue
		try {
			await run.present(
				await walletTransaction(run, chain, record, wallet, claim),
			)
		} catch (error) {
			log(`${account}: cannot be built (${message(error)}); the others go on`)
		}
	}

	if (unfinished > 0) {
		log(
			`${unfinished} wallet(s) not yet accepted; nothing waits for them. Run claims again to see who has signed.`,
		)
		return
	}
	log("every configured wallet is accepted by the share token's verifier")
}

async function walletTransaction(
	run: ClaimsRun,
	chain: ClaimsChain,
	{ contracts }: OnboardingRecord,
	wallet: Pending,
	kept: KeptClaim,
): Promise<ToSign> {
	const { account } = wallet.status
	const claim = signedClaimOf(kept)
	const signable =
		wallet.plan.kind === "onboard"
			? prepareForSigning(
					run.net,
					await chain.prepareOnboard(account, [claim], ONBOARD_TX_SECONDS),
					{
						source: account,
						contractId: contracts.identity_registry,
						contractName: "identity_registry",
						fn: "onboard",
						args: [account, [claim]],
						feeCeiling: run.walletFeeCeiling ?? WALLET_FEE_CEILING_STROOPS,
						ceilingHint: EXTEND_FIRST,
					},
				)
			: prepareForSigning(
					run.net,
					await chain.prepareAddClaim(
						account,
						wallet.identity,
						claim,
						ONBOARD_TX_SECONDS,
					),
					{
						source: account,
						contractId: wallet.identity,
						contractName: "the wallet's identity",
						fn: "add_claim",
						args: [
							claim.topic,
							claim.scheme,
							claim.issuer,
							claim.signature,
							claim.data,
							claim.uri,
						],
						feeCeiling: run.walletFeeCeiling ?? WALLET_FEE_CEILING_STROOPS,
						ceilingHint: EXTEND_FIRST,
					},
				)
	return {
		...signable,
		signer: account,
		what:
			wallet.plan.kind === "onboard"
				? `${account} onboards itself with a demonstration KYC claim ending ${claimEnd(kept)}`
				: `${account} adds a fresh demonstration KYC claim, ending ${claimEnd(kept)}, to its identity`,
		notes: WALLET_NOTES,
	}
}
