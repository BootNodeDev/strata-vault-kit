import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
	Account,
	Address,
	Contract,
	Keypair,
	StrKey,
	TransactionBuilder,
	xdr,
	type Transaction,
} from "@stellar/stellar-sdk"
import { describe, expect, it, vi } from "vitest"

import { type SignedClaim } from "../../../app-lib/clients/identity_registry/dist/index.js"
import { ROLE_NAMES, type RoleName } from "./accounts.js"
import {
	readClaimsRecord,
	writeClaimsRecord,
	type ClaimsRecord,
} from "./claims-record.js"
import { KYC_TOPIC } from "./claims.js"
import { type ContractName } from "./deployment.js"
import { OWNER_FEE_CEILING_STROOPS, type TxStatus } from "./handover.js"
import { networkNamed } from "./network.js"
import {
	KEY_EXPOSURE,
	ONBOARD_TX_SECONDS,
	planWallet,
	runClaims,
	WALLET_FEE_CEILING_STROOPS,
	WALLET_NOTES,
	walletProblems,
	type ClaimsChain,
	type ClaimsRun,
	type ToSign,
	type WalletStatus,
} from "./onboarding.js"

// Records every file write, by any module, so a test can show no secret reaches the disk.
const disk = vi.hoisted(() => {
	const writes: string[] = []
	const shown = (value: unknown): string =>
		value instanceof Uint8Array
			? [
					Buffer.from(value).toString("utf8"),
					Buffer.from(value).toString("hex"),
					Buffer.from(value).toString("base64"),
				].join(" ")
			: String(value)
	const recording = (module: object) => {
		const wrapped = Object.fromEntries(
			Object.entries(module).map(([name, fn]) => [
				name,
				typeof fn === "function" &&
				/^(write|append|createWriteStream)/.test(name)
					? (...args: unknown[]) => {
							writes.push(args.map(shown).join(" "))
							return (fn as (...a: unknown[]) => unknown)(...args)
						}
					: fn,
			]),
		)
		return { ...wrapped, default: wrapped }
	}
	return { writes, recording }
})
vi.mock("node:fs", async (original) => disk.recording(await original()))
vi.mock("node:fs/promises", async (original) =>
	disk.recording(await original()),
)

const net = networkNamed("local")
const contractId = (seed: number) =>
	StrKey.encodeContract(Buffer.alloc(32, seed))
const C = {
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
const COMMIT = "0123456789abcdef0123456789abcdef01234567"
const LEDGER_TIME = 1_000_000n
const NONCE = 3

const randomRoles = () =>
	Object.fromEntries(
		ROLE_NAMES.map((name) => [name, Keypair.random().publicKey()]),
	) as Record<RoleName, string>

const statusOf = (
	account: string,
	change: Partial<WalletStatus> = {},
): WalletStatus => ({
	account,
	exists: true,
	identity: undefined,
	verdict: "refused",
	frozen: false,
	claimValidUntil: undefined,
	trustline: false,
	...change,
})

// The fake registry derives a wallet's identity from its public key.
const identityOf = (account: string) =>
	StrKey.encodeContract(Keypair.fromPublicKey(account).rawPublicKey())

describe("planWallet", () => {
	const account = Keypair.random().publicKey()
	const identity = contractId(20)

	it.each([
		["no account", { exists: false }, { kind: "needs-account" }],
		["an account without an identity", {}, { kind: "onboard" }],
		[
			"a frozen wallet, even one the verifier accepts",
			{ identity, verdict: "accepted", frozen: true },
			{ kind: "frozen" },
		],
		[
			"a verifier that fails instead of answering",
			{ identity, verdict: "fault", claimValidUntil: LEDGER_TIME - 1n },
			{ kind: "fault" },
		],
		[
			"an identity the verifier refuses",
			{ identity, claimValidUntil: LEDGER_TIME + 10n },
			{ kind: "renew", reason: "not accepted" },
		],
		[
			"a claim that has expired",
			{ identity, claimValidUntil: LEDGER_TIME - 1n },
			{ kind: "renew", reason: "expired" },
		],
		["an accepted wallet", { identity, verdict: "accepted" }, { kind: "done" }],
	] as const)("plans %s", (_, change, plan) => {
		expect(planWallet(statusOf(account, change), LEDGER_TIME)).toEqual(plan)
	})
})

describe("walletProblems", () => {
	const setup = {
		deployer: Keypair.random().publicKey(),
		governance: Keypair.random().publicKey(),
	}
	const roles = randomRoles()
	const owner = Keypair.random().publicKey()
	const problemsFor = (wallets: string[]) =>
		walletProblems({ owner, wallets, roles }, setup)

	it("passes wallets of their own", () => {
		expect(
			problemsFor([Keypair.random().publicKey(), Keypair.random().publicKey()]),
		).toEqual([])
	})

	it("refuses a malformed or repeated address, a setup key, the owner and a role", () => {
		const twice = Keypair.random().publicKey()
		expect(
			problemsFor([
				"GNOTANADDRESS",
				twice,
				twice,
				setup.governance,
				owner,
				roles.custodian,
			]),
		).toEqual([
			"wallets: GNOTANADDRESS is not an account address (G...)",
			`wallets: ${twice} is listed twice`,
			`wallets: ${setup.governance} is a setup key, which holds authority`,
			`wallets: ${owner} is the owner, which holds authority`,
			`wallets: ${roles.custodian} is roles.custodian, which holds authority`,
		])
	})
})

const sorted = (entries: Array<[string, xdr.ScVal]>) =>
	xdr.ScVal.scvMap(
		entries
			.sort(([a], [b]) => a.localeCompare(b))
			.map(
				([key, val]) =>
					new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val }),
			),
	)

const claimScVal = (claim: SignedClaim) =>
	sorted([
		["data", xdr.ScVal.scvBytes(claim.data)],
		["issuer", new Address(claim.issuer).toScVal()],
		["scheme", xdr.ScVal.scvU32(claim.scheme)],
		["signature", xdr.ScVal.scvBytes(claim.signature)],
		["topic", xdr.ScVal.scvU32(claim.topic)],
		["uri", xdr.ScVal.scvString(claim.uri)],
	])

// An unsigned call the way the RPC returns it built: one operation, a validity window, a fee.
const built = (
	source: string,
	contract: string,
	fn: string,
	args: xdr.ScVal[],
	validSeconds: number,
	fee = 100n,
) =>
	new TransactionBuilder(new Account(source, "7"), {
		fee: fee.toString(),
		networkPassphrase: net.passphrase,
	})
		.addOperation(new Contract(contract).call(fn, ...args))
		.setTimeout(validSeconds)
		.build()
		.toXDR()

const READS = new Set([
	"passphrase",
	"exists",
	"keyAllowed",
	"status",
	"wallet",
	"ledgerTime",
	"identityAddress",
	"nonce",
])

// Answers each wallet's state and records every call it serves; a shown transaction takes effect only once signed.
function fakeChain(wallets: WalletStatus[]) {
	const state = new Map(
		wallets.map((wallet) => [wallet.account, { ...wallet }]),
	)
	const allowed = new Set<string>()
	const statuses = new Map<string, TxStatus>()
	const calls: Array<{ method: string; args: unknown[] }> = []
	const onboarded: SignedClaim[][] = []
	const added: SignedClaim[] = []
	const fees = new Map<string, bigint>()
	const failing = new Set<string>()
	let nonce = NONCE
	const served = <T>(method: string, args: unknown[], answer: () => T) => {
		calls.push({ method, args })
		return Promise.resolve().then(answer)
	}
	const chain: ClaimsChain = {
		passphrase: () => served("passphrase", [], () => net.passphrase),
		exists: (address) => served("exists", [address], () => true),
		keyAllowed: (publicKey) =>
			served("keyAllowed", [publicKey], () =>
				allowed.has(publicKey.toString("hex")),
			),
		prepareAllowKey: (owner, publicKey, validSeconds) =>
			served("prepareAllowKey", [owner, publicKey], () =>
				built(
					owner,
					C.claim_issuer,
					"allow_key",
					[
						xdr.ScVal.scvBytes(publicKey),
						new Address(C.claim_topics).toScVal(),
						xdr.ScVal.scvU32(KYC_TOPIC),
					],
					validSeconds,
				),
			),
		status: (hash) =>
			served("status", [hash], () => statuses.get(hash) ?? { kind: "pending" }),
		wallet: (account) =>
			served("wallet", [account], () => {
				const wallet = state.get(account)
				if (wallet === undefined || failing.has(`wallet ${account}`))
					throw new Error("the RPC timed out")
				return { ...wallet }
			}),
		ledgerTime: () => served("ledgerTime", [], () => LEDGER_TIME),
		identityAddress: (account) =>
			served("identityAddress", [account], () => identityOf(account)),
		nonce: (identity) => served("nonce", [identity], () => nonce),
		prepareOnboard: (account, claims, validSeconds) =>
			served("prepareOnboard", [account, claims], () => {
				if (failing.has(`build ${account}`))
					throw new Error("the call cannot be built: Error(Contract, #300)")
				onboarded.push(claims)
				return built(
					account,
					C.identity_registry,
					"onboard",
					[
						new Address(account).toScVal(),
						xdr.ScVal.scvVec(claims.map(claimScVal)),
					],
					validSeconds,
					fees.get(account),
				)
			}),
		prepareAddClaim: (account, identity, claim, validSeconds) =>
			served("prepareAddClaim", [account, identity, claim], () => {
				added.push(claim)
				return built(
					account,
					identity,
					"add_claim",
					[
						xdr.ScVal.scvU32(claim.topic),
						xdr.ScVal.scvU32(claim.scheme),
						new Address(claim.issuer).toScVal(),
						xdr.ScVal.scvBytes(claim.signature),
						xdr.ScVal.scvBytes(claim.data),
						xdr.ScVal.scvString(claim.uri),
					],
					validSeconds,
				)
			}),
	}
	// The signer's wallet: applies what it is shown.
	const sign = (tx: ToSign): Promise<void> => {
		const decoded = TransactionBuilder.fromXDR(
			tx.xdr,
			net.passphrase,
		) as Transaction
		const [operation] = decoded.operations
		if (operation?.type !== "invokeHostFunction") throw new Error("not a call")
		const call = operation.func.invokeContract()
		const fn = call.functionName().toString()
		if (fn === "allow_key")
			allowed.add(call.args()[0]?.bytes().toString("hex") ?? "")
		const wallet = state.get(tx.signer)
		if (wallet !== undefined && (fn === "onboard" || fn === "add_claim")) {
			wallet.identity = identityOf(tx.signer)
			wallet.verdict = "accepted"
		}
		statuses.set(tx.hash, { kind: "success" })
		return Promise.resolve()
	}
	return {
		chain,
		calls,
		onboarded,
		added,
		sign,
		state,
		allowed,
		fees,
		failing,
		moveNonce: () => {
			nonce += 1
		},
	}
}

function runWith(wallets: WalletStatus[], overrides: Partial<ClaimsRun> = {}) {
	const fake = fakeChain(wallets)
	const shown: ToSign[] = []
	const steps: string[] = []
	const log: string[] = []
	const made: Keypair[] = []
	const roles = randomRoles()
	let kept: ClaimsRecord = { keys: [], claims: {} }
	const run: ClaimsRun = {
		net,
		argv: [],
		env: {},
		commit: COMMIT,
		dryRun: false,
		readConfig: () => {
			steps.push("config")
			return {
				owner: Keypair.random().publicKey(),
				wallets: wallets.map((wallet) => wallet.account),
				roles,
			}
		},
		readRecord: () => ({
			deployer: Keypair.random().publicKey(),
			governance: Keypair.random().publicKey(),
			contracts: C,
			asset: { code: "USDC", issuer: Keypair.random().publicKey() },
		}),
		readClaims: () => {
			steps.push("read claims")
			return structuredClone(kept)
		},
		writeClaims: (record) => {
			steps.push("write claims")
			kept = structuredClone(record)
		},
		newKey: () => {
			steps.push("new key")
			const key = Keypair.random()
			made.push(key)
			return key
		},
		connect: () => fake.chain,
		present: async (tx) => {
			shown.push(tx)
			if (tx.signer === roles["kyc-provider"]) await fake.sign(tx)
		},
		now: () => Date.now(),
		sleep: () => Promise.resolve(),
		pollMs: 0,
		log: (line) => log.push(line),
		...overrides,
	}
	return {
		run,
		shown,
		steps,
		log,
		made,
		roles,
		kept: () => kept,
		...fake,
	}
}

const wallet = () => statusOf(Keypair.random().publicKey())
const fnOf = (tx: ToSign) => tx.description.split("(")[0]

describe("runClaims", () => {
	it("one key signs every pending wallet's claim; the owner allows it, then each wallet gets its own onboarding", async () => {
		const first = wallet()
		const second = wallet()
		const { run, shown, roles, made, kept } = runWith([first, second])

		await runClaims(run)

		const [key] = made
		expect(made).toHaveLength(1)
		expect(shown.map((tx) => [tx.signer, fnOf(tx)])).toEqual([
			[roles["kyc-provider"], "allow_key"],
			[first.account, "onboard"],
			[second.account, "onboard"],
		])
		expect(shown[0]?.description).toContain(
			`allow_key("${key?.rawPublicKey().toString("hex")}", "${C.claim_topics}", ${KYC_TOPIC})`,
		)
		expect(kept().keys.map((entry) => entry.publicKey)).toEqual([
			key?.publicKey(),
		])
		expect(Object.keys(kept().claims)).toEqual([first.account, second.account])
	})

	it("signs the bytes OpenZeppelin's claim issuer verifies", async () => {
		const account = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey()
		const key = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9))
		const { run, onboarded } = runWith([statusOf(account)], {
			newKey: () => key,
		})

		await runClaims(run)

		// 0x01, network id, issuer and identity as ScVal addresses, topic, nonce, then the claim data.
		const u32 = (value: number) =>
			Buffer.from(value.toString(16).padStart(8, "0"), "hex")
		const u64 = (value: bigint) =>
			Buffer.from(value.toString(16).padStart(16, "0"), "hex")
		const contractScVal = (hash: Buffer) =>
			Buffer.concat([Buffer.from("0000001200000001", "hex"), hash])
		const createdAt = LEDGER_TIME - 60n
		const validUntil = createdAt + 365n * 24n * 60n * 60n
		const data = Buffer.concat([
			u64(createdAt),
			u64(validUntil),
			Buffer.from("harness test claim"),
		])
		const message = Buffer.concat([
			Buffer.from([0x01]),
			createHash("sha256").update(net.passphrase).digest(),
			contractScVal(Buffer.alloc(32, 8)),
			contractScVal(Keypair.fromPublicKey(account).rawPublicKey()),
			u32(KYC_TOPIC),
			u32(NONCE),
			data,
		])
		const [[claim] = []] = onboarded
		expect(claim).toMatchObject({
			topic: 1,
			scheme: 101,
			issuer: C.claim_issuer,
			data,
			uri: "",
		})
		expect(claim?.signature.subarray(0, 32)).toEqual(key.rawPublicKey())
		expect(
			key.verify(message, claim?.signature.subarray(32) ?? Buffer.alloc(0)),
		).toBe(true)
	})

	it.each([
		["a run that finishes", "finishes"],
		["a run whose record cannot be written", "unwritable"],
		["a run with a wallet that cannot be built after signing", "unbuildable"],
	] as const)(
		"never writes or prints the key's secret in %s",
		async (_, outcome) => {
			const dir = mkdtempSync(join(tmpdir(), "claims-"))
			const file =
				outcome === "unwritable"
					? join(dir, "missing", "deployed.local.claims.json")
					: join(dir, "deployed.local.claims.json")
			const printed: string[] = []
			const capture = (...args: unknown[]) => {
				printed.push(args.map(String).join(" "))
				return true
			}
			const spies = [
				vi.spyOn(console, "log").mockImplementation(capture),
				vi.spyOn(console, "info").mockImplementation(capture),
				vi.spyOn(console, "warn").mockImplementation(capture),
				vi.spyOn(console, "error").mockImplementation(capture),
				vi.spyOn(process.stdout, "write").mockImplementation(capture),
				vi.spyOn(process.stderr, "write").mockImplementation(capture),
			]
			const envBefore = { ...process.env }
			disk.writes.length = 0
			try {
				const first = wallet()
				const { run, shown, log, made, failing } = runWith([first, wallet()], {
					readClaims: () => readClaimsRecord(file),
					writeClaims: (record) => writeClaimsRecord(file, record),
				})
				if (outcome === "unbuildable") failing.add(`build ${first.account}`)

				const failure = await runClaims(run).then(
					() => "",
					(error: unknown) =>
						error instanceof Error
							? `${error.message}\n${error.stack ?? ""}`
							: String(error),
				)

				const [key] = made
				if (key === undefined) throw new Error("no key was made")
				const secrets = [
					key.secret(),
					key.rawSecretKey().toString("hex"),
					key.rawSecretKey().toString("base64"),
				]
				if (outcome === "unwritable") {
					expect(failure).toContain("ENOENT")
					expect(readdirSync(dir)).toEqual([])
				} else {
					expect(failure).toBe("")
					expect(readdirSync(dir)).toEqual(["deployed.local.claims.json"])
				}
				if (outcome === "unbuildable")
					expect(log.join("\n")).toContain(`${first.account}: cannot be built`)
				expect(disk.writes.length).toBeGreaterThan(0)
				for (const write of disk.writes) expect(write).toContain(file)
				const everything = [
					failure,
					...disk.writes,
					...(outcome === "unwritable" ? [] : [readFileSync(file, "utf8")]),
					...log,
					...printed,
					JSON.stringify(shown),
					...Object.values(process.env),
				].join("\n")
				for (const secret of secrets) expect(everything).not.toContain(secret)
				expect(everything).toContain(key.publicKey())
				expect(process.env).toEqual(envBefore)
			} finally {
				for (const spy of spies) spy.mockRestore()
				rmSync(dir, { recursive: true })
			}
		},
	)

	it("says what the key could do, that it is gone, what remove_key does, and what a later wallet costs", async () => {
		const { run, log } = runWith([wallet()])

		await runClaims(run)

		for (const line of KEY_EXPOSURE) expect(log).toContain(line)
		const exposure = KEY_EXPOSURE.join(" ")
		expect(exposure).toContain("any wallet")
		expect(exposure).toContain("never in a file")
		expect(exposure).toContain("remove_key")
		expect(exposure).toContain("one more allow_key")
	})

	it("gives a holder a week, the fee, the claim's end and the signing order", async () => {
		const only = wallet()
		const { run, shown } = runWith([only])
		const before = Date.now()

		await runClaims(run)

		const onboarding = shown.at(-1)
		const validFor = (onboarding?.validUntil.getTime() ?? 0) - before
		expect(validFor).toBeGreaterThan((ONBOARD_TX_SECONDS - 60) * 1000)
		expect(validFor).toBeLessThanOrEqual((ONBOARD_TX_SECONDS + 60) * 1000)
		expect(onboarding?.description).toContain("fee at most 0.0000100 XLM")
		const end = new Date(
			Number(LEDGER_TIME - 60n + 365n * 24n * 60n * 60n) * 1000,
		).toISOString()
		expect(onboarding?.what).toContain(`ending ${end}`)
		expect(onboarding?.notes).toEqual(WALLET_NOTES)
		expect(shown[0]?.notes).toEqual([])
	})

	it("passes a wallet fee above the owner's ceiling but under the wallet ceiling, and refuses one above it for that wallet only", async () => {
		const costly = wallet()
		const tooCostly = wallet()
		const cheap = wallet()
		const { run, shown, fees, log } = runWith([costly, tooCostly, cheap])
		fees.set(costly.account, OWNER_FEE_CEILING_STROOPS + 1n)
		fees.set(tooCostly.account, WALLET_FEE_CEILING_STROOPS + 1n)

		await runClaims(run)

		expect(shown.slice(1).map((tx) => tx.signer)).toEqual([
			costly.account,
			cheap.account,
		])
		expect(log.join("\n")).toContain(
			`${tooCostly.account}: cannot be built (the prepared onboard on identity_registry would pay`,
		)
		expect(log.join("\n")).toContain(
			"it was not printed for signing. Run npm run extend, then this command again",
		)
	})

	it("takes a run's own wallet fee ceiling, for a network priced unlike mainnet", async () => {
		const first = wallet()
		const { run, shown, fees } = runWith([first], {
			walletFeeCeiling: 100_000_000n,
		})
		fees.set(first.account, 20_544_394n)

		await runClaims(run)

		expect(shown.map((tx) => [tx.signer, fnOf(tx)])).toContainEqual([
			first.account,
			"onboard",
		])
	})

	it("signs no on-chain transaction with any key, in any path", async () => {
		const identity = contractId(30)
		const { run, shown, calls } = runWith([
			wallet(),
			statusOf(Keypair.random().publicKey(), {
				identity,
				claimValidUntil: LEDGER_TIME - 1n,
			}),
			statusOf(Keypair.random().publicKey(), {
				identity,
				verdict: "accepted",
			}),
		])

		await runClaims(run)

		expect(shown).toHaveLength(3)
		for (const tx of shown) {
			const decoded = TransactionBuilder.fromXDR(tx.xdr, net.passphrase)
			expect(decoded.signatures).toHaveLength(0)
		}
		for (const call of calls)
			for (const arg of call.args) expect(arg).not.toBeInstanceOf(Keypair)
	})

	it("renews a lapsed claim with add_claim and prints when the old one ended", async () => {
		const stale = statusOf(Keypair.random().publicKey(), {
			identity: contractId(31),
			claimValidUntil: LEDGER_TIME - 1n,
		})
		const { run, shown, log } = runWith([stale])

		await runClaims(run)

		expect(shown.at(-1)?.description).toMatch(/^add_claim\(/)
		expect(shown.at(-1)?.signer).toBe(stale.account)
		const status = log.find((line) => line.startsWith(stale.account))
		expect(status).toContain(
			`claim ends ${new Date(Number(LEDGER_TIME - 1n) * 1000).toISOString()}`,
		)
		expect(status).toContain("(claim expired)")
	})

	it("builds nothing for a frozen wallet or one whose verifier fails, and says why", async () => {
		const frozen = statusOf(Keypair.random().publicKey(), {
			identity: contractId(32),
			verdict: "accepted",
			frozen: true,
		})
		const faulty = statusOf(Keypair.random().publicKey(), {
			identity: contractId(33),
			verdict: "fault",
			claimValidUntil: LEDGER_TIME - 1n,
		})
		const { run, shown, steps, calls, log } = runWith([frozen, faulty])

		await runClaims(run)

		expect(shown).toEqual([])
		expect(steps).not.toContain("new key")
		expect(calls.map((call) => call.method)).not.toContain("prepareAddClaim")
		const text = log.join("\n")
		expect(text).toContain(
			`${frozen.account}: account exists, identity ${frozen.identity}, accepted by the share token's verifier, frozen on the share token`,
		)
		expect(text).toContain(
			"the share token's verifier fails instead of answering",
		)
		expect(text).toContain("2 wallet(s) not yet accepted")
	})

	it("reports a wallet it cannot read or build by address, and goes on to the others", async () => {
		const unreadable = wallet()
		const unbuildable = wallet()
		const fine = wallet()
		const { run, shown, log, failing } = runWith([
			unreadable,
			unbuildable,
			fine,
		])
		failing.add(`wallet ${unreadable.account}`)
		failing.add(`build ${unbuildable.account}`)

		await runClaims(run)

		expect(shown.slice(1).map((tx) => tx.signer)).toEqual([fine.account])
		const text = log.join("\n")
		const unread = log.find((line) => line.startsWith(unreadable.account))
		expect(unread).toContain("cannot be read (")
		expect(unread).toContain("the RPC timed out")
		expect(unread).toMatch(/; the others go on$/)
		expect(text).toContain(
			`${unbuildable.account}: cannot be built (the call cannot be built: Error(Contract, #300)); the others go on`,
		)
	})

	it("a dry run serves only reads, makes no key, writes nothing and shows nothing", async () => {
		const { run, shown, steps, calls, log } = runWith([wallet()], {
			dryRun: true,
		})

		await runClaims(run)

		expect(shown).toEqual([])
		expect(steps).toEqual(["config", "read claims"])
		expect(calls.map((call) => call.method)).toEqual([
			"passphrase",
			"ledgerTime",
			"wallet",
			"identityAddress",
			"nonce",
		])
		expect(calls.every((call) => READS.has(call.method))).toBe(true)
		const text = log.join("\n")
		expect(text).toContain("its holder signs onboard")
		expect(text).toContain("needs a new claim")
		expect(text).toContain("a run would make one key for 1 claim(s)")
	})

	it("a dry run after a run reports the kept claim and its key's allowance from the chain", async () => {
		const pending = wallet()
		const { run, calls, log, made } = runWith([pending])
		await runClaims(run)
		calls.length = 0
		log.length = 0

		await runClaims({ ...run, dryRun: true })

		expect(calls.every((call) => READS.has(call.method))).toBe(true)
		expect(calls.map((call) => call.method)).toContain("keyAllowed")
		expect(log.join("\n")).toContain(
			`${pending.account}: has a kept claim from ${made[0]?.publicKey()}, allowed now`,
		)
	})

	it("a re-run rebuilds a pending wallet's onboarding from the kept claim, with no key and no new allow_key", async () => {
		const first = wallet()
		const second = wallet()
		const { run, shown, sign, made, onboarded, steps } = runWith([
			first,
			second,
		])
		await runClaims(run)
		const firstOnboarding = shown.find((tx) => tx.signer === first.account)
		if (firstOnboarding === undefined) throw new Error("not shown")
		await sign(firstOnboarding)
		shown.length = 0
		steps.length = 0

		await runClaims(run)

		expect(shown.map((tx) => [tx.signer, fnOf(tx)])).toEqual([
			[second.account, "onboard"],
		])
		expect(made).toHaveLength(1)
		expect(steps).not.toContain("new key")
		expect(steps).not.toContain("write claims")
		expect(onboarded.at(-1)).toEqual(onboarded[1])
	})

	it("a kept claim whose key was removed is signed afresh with a new key, and only the new key is offered", async () => {
		const pending = wallet()
		const { run, shown, made, allowed, calls, log, kept } = runWith([pending])
		await runClaims(run)
		const [removed] = made
		if (removed === undefined) throw new Error("no key was made")
		allowed.delete(removed.rawPublicKey().toString("hex"))
		shown.length = 0
		calls.length = 0

		await runClaims(run)

		expect(made).toHaveLength(2)
		const allowances = calls
			.filter((call) => call.method === "prepareAllowKey")
			.map((call) => (call.args[1] as Buffer).toString("hex"))
		expect(allowances).toEqual([made[1]?.rawPublicKey().toString("hex")])
		expect(shown.map((tx) => fnOf(tx))).toEqual(["allow_key", "onboard"])
		expect(log.join("\n")).toContain(
			`${pending.account}: its kept claim is from an earlier key, ${removed.publicKey()}, which the claim issuer does not allow now; this run signs a fresh claim with its own new key`,
		)
		expect(kept().claims[pending.account]?.key).toBe(made[1]?.publicKey())
	})

	it.each([
		["the owner never sent it", false],
		["it landed after the run ended, and the owner then removed the key", true],
	])(
		"never offers an earlier run's key again when its allow_key was shown and %s",
		async (_, landedThenRemoved) => {
			const pending = wallet()
			const { run, shown, made, calls, allowed, roles } = runWith([pending])
			await expect(
				runClaims({
					...run,
					present: (tx) =>
						tx.signer === roles["kyc-provider"]
							? Promise.reject(new Error("the operator stopped the run"))
							: Promise.resolve(),
				}),
			).rejects.toThrow("the operator stopped the run")
			const [earlier] = made
			if (earlier === undefined) throw new Error("no key was made")
			const earlierHex = earlier.rawPublicKey().toString("hex")
			if (landedThenRemoved) {
				allowed.add(earlierHex)
				allowed.delete(earlierHex)
			}
			shown.length = 0
			calls.length = 0

			await runClaims(run)

			expect(made).toHaveLength(2)
			const allowances = calls
				.filter((call) => call.method === "prepareAllowKey")
				.map((call) => (call.args[1] as Buffer).toString("hex"))
			expect(allowances).toEqual([made[1]?.rawPublicKey().toString("hex")])
			expect(allowances).not.toContain(earlierHex)
			expect(shown[0]?.what).toBe(
				`the claim issuer's owner allows the claim key ${made[1]?.publicKey()}, made in this run`,
			)
		},
	)

	it("a dry run says a removed key's claim would be signed afresh, and offers no allow_key for it", async () => {
		const pending = wallet()
		const { run, made, allowed, log } = runWith([pending])
		await runClaims(run)
		allowed.delete(made[0]?.rawPublicKey().toString("hex") ?? "")
		log.length = 0

		await runClaims({ ...run, dryRun: true })

		const text = log.join("\n")
		expect(text).toContain(`${pending.account}: needs a new claim`)
		expect(text).not.toContain(`allow_key for ${made[0]?.publicKey()}`)
		expect(text).toContain("a run would make one key for 1 claim(s)")
	})

	it("a wallet added later gets a new key and one more allow_key; the kept claims stay", async () => {
		const first = wallet()
		const later = wallet()
		const { run, shown, made, kept } = runWith([first, later])
		await runClaims({
			...run,
			readConfig: () => ({ ...run.readConfig(), wallets: [first.account] }),
		})
		shown.length = 0

		await runClaims(run)

		expect(made).toHaveLength(2)
		expect(shown.map((tx) => fnOf(tx))).toEqual([
			"allow_key",
			"onboard",
			"onboard",
		])
		expect(shown[0]?.description).toContain(
			made[1]?.rawPublicKey().toString("hex"),
		)
		expect(kept().claims[first.account]?.key).toBe(made[0]?.publicKey())
		expect(kept().claims[later.account]?.key).toBe(made[1]?.publicKey())
		expect(kept().keys).toHaveLength(2)
	})

	it.each([
		["the issuer's nonce moved", { moveNonce: true, onChain: false }],
		[
			"the kept claim is the one already failing on chain",
			{ moveNonce: false, onChain: true },
		],
	])("signs afresh when %s", async (_, { moveNonce, onChain }) => {
		const only = wallet()
		const fake = runWith([only])
		await runClaims(fake.run)
		const firstClaim = fake.kept().claims[only.account]
		if (firstClaim === undefined) throw new Error("no claim kept")
		if (moveNonce) fake.moveNonce()
		if (onChain)
			fake.state.set(only.account, {
				...only,
				identity: identityOf(only.account),
				claimValidUntil: BigInt(firstClaim.validUntil),
			})

		await runClaims(fake.run)

		expect(fake.made).toHaveLength(2)
	})

	it("a mainnet run without the confirmation refuses before anything is read or made", async () => {
		const { run, steps } = runWith([wallet()], {
			net: networkNamed("mainnet"),
			argv: ["node", "onboard-wallets.ts", "--network", "mainnet"],
		})

		await expect(runClaims(run)).rejects.toThrow(
			"a mainnet onboarding asks you to set CONFIRM_MAINNET",
		)
		expect(steps).toEqual([])
	})

	it("refuses testnet", async () => {
		const { run } = runWith([wallet()], { net: networkNamed("testnet") })

		await expect(runClaims(run)).rejects.toThrow(
			"claims does not run on testnet",
		)
	})

	it("refuses an RPC that serves another network before building anything", async () => {
		const { run, chain, shown, steps } = runWith([wallet()])
		chain.passphrase = () =>
			Promise.resolve("Test SDF Network ; September 2015")

		await expect(runClaims(run)).rejects.toThrow('serves "Test SDF Network')
		expect(shown).toEqual([])
		expect(steps).not.toContain("new key")
	})

	it("refuses a configuration that lists a role holder", async () => {
		const { run, roles, shown } = runWith([wallet()])
		const config = run.readConfig()

		await expect(
			runClaims({
				...run,
				readConfig: () => ({ ...config, wallets: [roles.treasury] }),
			}),
		).rejects.toThrow(`wallets: ${roles.treasury} is roles.treasury`)
		expect(shown).toEqual([])
	})

	it("once every wallet is accepted, makes no key and shows nothing", async () => {
		const { run, steps, log, shown } = runWith([
			statusOf(Keypair.random().publicKey(), {
				identity: contractId(34),
				verdict: "accepted",
			}),
		])

		await runClaims(run)

		expect(shown).toEqual([])
		expect(steps).not.toContain("new key")
		expect(log.at(-1)).toBe(
			"every configured wallet is accepted by the share token's verifier",
		)
	})
})
