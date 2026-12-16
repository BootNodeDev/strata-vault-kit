import {
	existsSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
	Account,
	Keypair,
	StrKey,
	xdr,
	type Transaction,
} from "@stellar/stellar-sdk"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"

import { type MainnetConfig } from "./mainnet.js"
import {
	applyMultisig,
	parseMultisigFile,
	policyProblems,
	rolesFileFor,
	sharedAddressProblems,
	verifyAuthorities,
	type AccountPolicy,
	type ApplyRun,
	type Authority,
	type MultisigFile,
	type MultisigServer,
} from "./multisig.js"
import { networkNamed } from "./network.js"

const keyOf = () => Keypair.random().publicKey()

const twoOfThree = (): AccountPolicy => ({
	masterWeight: 0,
	low: 2,
	medium: 2,
	high: 2,
	signers: [keyOf(), keyOf(), keyOf()].map((address) => ({
		address,
		weight: 1,
	})),
})

const problemsOf = (
	authority: Authority,
	change: Partial<AccountPolicy>,
	setupKeys: string[] = [],
) => policyProblems(authority, { ...twoOfThree(), ...change }, setupKeys)

describe("policyProblems", () => {
	it("accepts a 2-of-3 for governance and the others", () => {
		expect(problemsOf("governance", {})).toEqual([])
		expect(problemsOf("treasury", {})).toEqual([])
	})

	it("reports one line for an account only the master key signs", () => {
		const single = { masterWeight: 1, low: 0, medium: 0, high: 0, signers: [] }
		expect(policyProblems("treasury", single, [])).toEqual([
			"treasury: not a multisig: only the master key signs",
		])
	})

	it("refuses a master key that still weighs", () => {
		expect(problemsOf("treasury", { masterWeight: 1 })).toEqual([
			expect.stringContaining("treasury: the master key has weight 1"),
		])
	})

	it("refuses an account that one lost key locks out", () => {
		const two = twoOfThree().signers.slice(0, 2)
		expect(problemsOf("governance", { signers: two })).toEqual([
			expect.stringContaining("losing the heaviest key"),
		])
	})

	it("refuses a medium threshold the signers cannot reach", () => {
		const problems = problemsOf("treasury", { low: 4, medium: 4, high: 2 })
		expect(problems).toEqual(
			expect.arrayContaining([
				expect.stringContaining("medium threshold 4 cannot be reached"),
			]),
		)
	})

	it("refuses a low threshold that differs from medium", () => {
		expect(problemsOf("treasury", { low: 1 })).toEqual([
			expect.stringContaining("low threshold 1 is not the medium threshold 2"),
		])
	})

	it("needs governance medium to equal high", () => {
		expect(problemsOf("governance", { high: 1 })).toEqual([
			expect.stringContaining("governance needs medium = high, found 2 and 1"),
		])
	})

	it("needs high at least medium for every authority", () => {
		for (const authority of ["treasury", "attester", "compliance"] as const)
			expect(problemsOf(authority, { high: 1 })).toEqual([
				expect.stringContaining("the high threshold 1 is below the medium"),
			])
	})

	it("refuses a high threshold of 0", () => {
		expect(problemsOf("treasury", { low: 1, medium: 1, high: 0 })).toEqual(
			expect.arrayContaining([
				expect.stringContaining("the high threshold 0 is below the medium"),
			]),
		)
	})

	it("counts the signers alone, never the master key, for lockout", () => {
		const two = twoOfThree().signers.slice(0, 2)
		const problems = problemsOf("governance", { signers: two, masterWeight: 1 })
		expect(problems).toEqual(
			expect.arrayContaining([
				expect.stringContaining("the master key has weight 1"),
				expect.stringContaining("losing the heaviest key"),
			]),
		)
	})

	it("says an account with no signers and no master weight is locked out", () => {
		const locked = { masterWeight: 0, low: 0, medium: 0, high: 0, signers: [] }
		expect(policyProblems("treasury", locked, [])).toEqual([
			"treasury: locked out: no signer and the master key has weight 0",
		])
	})

	it("needs a guardian that one key can act as, with a majority at high", () => {
		const guardian = { low: 1, medium: 1, high: 2 }
		expect(problemsOf("guardian", guardian)).toEqual([])
		expect(problemsOf("guardian", { ...guardian, low: 2, medium: 2 })).toEqual([
			expect.stringContaining("guardian needs medium 1, found 2"),
		])
		expect(problemsOf("guardian", { ...guardian, high: 1 })).toEqual([
			expect.stringContaining("guardian needs a high threshold above half"),
		])
	})

	it("needs medium to be a majority outside the guardian", () => {
		expect(problemsOf("attester", { low: 1, medium: 1 })).toEqual([
			expect.stringContaining("not a majority"),
		])
	})

	it("puts the majority line just above half the signer weight", () => {
		const four = [keyOf(), keyOf(), keyOf(), keyOf()].map((address) => ({
			address,
			weight: 1,
		}))
		const guardian = { signers: four, low: 1, medium: 1 }
		expect(problemsOf("guardian", { ...guardian, high: 2 })).toEqual([
			expect.stringContaining("guardian needs a high threshold above half"),
		])
		expect(problemsOf("guardian", { ...guardian, high: 3 })).toEqual([])
		expect(
			problemsOf("treasury", { signers: four, low: 2, medium: 2, high: 3 }),
		).toEqual([expect.stringContaining("not a majority")])
		expect(
			problemsOf("treasury", { signers: four, low: 3, medium: 3, high: 3 }),
		).toEqual([])
	})

	it("holds compliance-backup to the compliance policy", () => {
		expect(problemsOf("compliance-backup", {})).toEqual([])
		expect(problemsOf("compliance-backup", { high: 1 })).toEqual([
			expect.stringContaining("the high threshold 1 is below the medium"),
		])
		const single = { masterWeight: 1, low: 0, medium: 0, high: 0, signers: [] }
		expect(policyProblems("compliance-backup", single, [])).toEqual([
			"compliance-backup: not a multisig: only the master key signs",
		])
	})

	it("refuses a signer that is not an ed25519 key", () => {
		const hash = StrKey.encodeSha256Hash(Buffer.alloc(32, 1))
		const [first, second] = twoOfThree().signers
		const signers = [
			first ?? { address: "", weight: 1 },
			second ?? { address: "", weight: 1 },
			{ address: hash, weight: 1 },
		]
		expect(problemsOf("treasury", { signers })).toEqual([
			`treasury: signer ${hash} is not an ed25519 public key: only G... signers are allowed`,
		])
	})

	it("refuses a deploy setup key as a signer", () => {
		const policy = twoOfThree()
		const [first] = policy.signers
		expect(
			policyProblems("compliance", policy, [first?.address ?? ""]),
		).toEqual([expect.stringContaining("is a setup key and a signer")])
	})
})

describe("rolesFileFor", () => {
	const mainnetFile = "/repo/scripts/harness/mainnet.json"

	it("defaults to the mainnet file on mainnet", () => {
		expect(rolesFileFor("mainnet", undefined, mainnetFile)).toBe(mainnetFile)
	})

	it.each(["local", "testnet"] as const)(
		"needs a file of its own on %s",
		(name) => {
			expect(() => rolesFileFor(name, undefined, mainnetFile)).toThrow(
				`on ${name}, name a roles file of its own with --config: mainnet.json holds the mainnet addresses`,
			)
		},
	)

	it("refuses the mainnet file off mainnet, however it is spelt", () => {
		for (const given of [
			mainnetFile,
			"/repo/scripts/../scripts/harness/mainnet.json",
		])
			expect(() => rolesFileFor("testnet", given, mainnetFile)).toThrow(
				"mainnet.json holds the mainnet addresses",
			)
	})

	it("takes another file off mainnet", () => {
		expect(rolesFileFor("testnet", "/tmp/drill.json", mainnetFile)).toBe(
			"/tmp/drill.json",
		)
	})

	describe("on disk", () => {
		const dir = mkdtempSync(join(tmpdir(), "roles-file-"))
		const real = join(dir, "mainnet.json")
		writeFileSync(real, "{}")
		afterAll(() => rmSync(dir, { recursive: true }))

		it("refuses a link to the mainnet file", () => {
			const link = join(dir, "link.json")
			symlinkSync(real, link)
			expect(() => rolesFileFor("testnet", link, real)).toThrow(
				"mainnet.json holds the mainnet addresses",
			)
		})

		it.skipIf(!existsSync(join(dir, "MAINNET.json")))(
			"refuses the mainnet file in another case on a case-blind disk",
			() => {
				expect(() =>
					rolesFileFor("testnet", join(dir, "Mainnet.json"), real),
				).toThrow("mainnet.json holds the mainnet addresses")
			},
		)

		it("takes a separate file next to it", () => {
			const drill = join(dir, "drill.json")
			writeFileSync(drill, "{}")
			expect(rolesFileFor("testnet", drill, real)).toBe(drill)
		})
	})
})

describe("sharedAddressProblems", () => {
	const shared = keyOf()

	it("refuses two authorities with different policies on one account", () => {
		expect(
			sharedAddressProblems({ governance: shared, guardian: shared }),
		).toEqual([expect.stringContaining("governance and guardian share")])
		expect(
			sharedAddressProblems({ guardian: shared, compliance: shared }),
		).toEqual([expect.stringContaining("guardian and compliance share")])
	})

	it("ignores addresses that are empty or not accounts", () => {
		expect(
			sharedAddressProblems({ guardian: "", treasury: "", attester: "x" }),
		).toEqual([])
		expect(
			sharedAddressProblems({ guardian: "x", treasury: "x", compliance: "" }),
		).toEqual([])
	})

	it("lets authorities with one policy share an account", () => {
		expect(
			sharedAddressProblems({ treasury: shared, attester: shared }),
		).toEqual([])
	})
})

describe("parseMultisigFile", () => {
	const entry = {
		account: keyOf(),
		signers: [keyOf(), keyOf(), keyOf()].map((address) => ({
			address,
			weight: 1,
		})),
		thresholds: { low: 2, medium: 2, high: 2 },
	}

	it("reads authorities with an address or create", () => {
		const text = JSON.stringify({
			governance: entry,
			treasury: { ...entry, account: "create" },
		})
		expect(Object.keys(parseMultisigFile(text))).toEqual([
			"governance",
			"treasury",
		])
	})

	it.each([
		["null", null],
		["a number", 3],
		["a list", []],
		["a string", "x"],
	])("names an authority entry that is %s instead of throwing", (_, value) => {
		expect(() =>
			parseMultisigFile(JSON.stringify({ governance: value })),
		).toThrow("governance is not an object")
	})

	it("refuses two authorities on one existing account", () => {
		const text = JSON.stringify({
			treasury: entry,
			attester: entry,
		})
		expect(() => parseMultisigFile(text)).toThrow(
			`treasury and attester name the same account ${entry.account}`,
		)
	})

	it("accepts compliance-backup in the file", () => {
		const text = JSON.stringify({ "compliance-backup": entry })
		expect(Object.keys(parseMultisigFile(text))).toEqual(["compliance-backup"])
	})

	it("lets two authorities create their own accounts", () => {
		const text = JSON.stringify({
			treasury: { ...entry, account: "create" },
			attester: { ...entry, account: "create" },
		})
		expect(Object.keys(parseMultisigFile(text))).toHaveLength(2)
	})

	it.each([
		[
			"a secret instead of a key",
			{
				...entry,
				signers: [{ address: Keypair.random().secret(), weight: 1 }],
			},
			"not a G... address",
		],
		[
			"a weight of 0, which would remove a signer",
			{ ...entry, signers: [{ address: keyOf(), weight: 0 }] },
			"not 1 to 255",
		],
		[
			"a weight above 255",
			{ ...entry, signers: [{ address: keyOf(), weight: 256 }] },
			"not 1 to 255",
		],
		[
			"a duplicate signer",
			{ ...entry, signers: [entry.signers[0], entry.signers[0]] },
			"twice",
		],
		[
			"the account as its own signer",
			{ ...entry, signers: [{ address: entry.account, weight: 1 }] },
			"the account itself",
		],
		[
			"more than 20 signers",
			{
				...entry,
				signers: Array.from({ length: 21 }, () => ({
					address: keyOf(),
					weight: 1,
				})),
			},
			"more than 20",
		],
		[
			"a bad account",
			{ ...entry, account: "later" },
			'neither a G... address nor "create"',
		],
		[
			"a missing threshold",
			{ ...entry, thresholds: { low: 1, medium: 1 } },
			"thresholds.high",
		],
	])("refuses %s", (_name, bad, message) => {
		expect(() =>
			parseMultisigFile(JSON.stringify({ governance: bad })),
		).toThrow(message)
	})

	it("refuses an unknown authority and invalid JSON", () => {
		expect(() =>
			parseMultisigFile(JSON.stringify({ custodian: entry })),
		).toThrow("custodian is not an authority")
		expect(() => parseMultisigFile("{")).toThrow("not JSON")
	})
})

interface FakeAccount extends AccountPolicy {
	sequence: string
}

// An account ledger that applies the setOptions and createAccount operations it is sent.
function fakeChain(initial: Record<string, Partial<FakeAccount>> = {}) {
	const accounts = new Map<string, FakeAccount>()
	const sent: Transaction[] = []
	const put = (address: string, policy: Partial<FakeAccount>) =>
		accounts.set(address, {
			masterWeight: 1,
			low: 0,
			medium: 0,
			high: 0,
			signers: [],
			sequence: "1",
			...policy,
		})
	for (const [address, policy] of Object.entries(initial)) put(address, policy)
	const entryOf = (address: string, account: FakeAccount) =>
		xdr.LedgerEntryData.account(
			new xdr.AccountEntry({
				accountId: Keypair.fromPublicKey(address).xdrAccountId(),
				balance: xdr.Int64.fromString("100000000000"),
				seqNum: xdr.Int64.fromString(account.sequence),
				numSubEntries: 0,
				inflationDest: null,
				flags: 0,
				homeDomain: "",
				thresholds: Buffer.from([
					account.masterWeight,
					account.low,
					account.medium,
					account.high,
				]),
				signers: account.signers.map(
					({ address, weight }) =>
						new xdr.Signer({
							key: xdr.SignerKey.signerKeyTypeEd25519(
								Keypair.fromPublicKey(address).rawPublicKey(),
							),
							weight,
						}),
				),
				ext: new xdr.AccountEntryExt(0),
			}),
		)
	const apply = (tx: Transaction) => {
		for (const op of tx.operations) {
			if (op.type === "createAccount") put(op.destination, {})
			if (op.type !== "setOptions") continue
			const account = accounts.get(op.source ?? tx.source)
			if (account === undefined) throw new Error("no such account")
			const { signer } = op
			if (signer !== undefined && "ed25519PublicKey" in signer)
				account.signers = [
					...account.signers.filter(
						(s) => s.address !== signer.ed25519PublicKey,
					),
					{ address: signer.ed25519PublicKey, weight: Number(signer.weight) },
				]
			account.masterWeight = op.masterWeight ?? account.masterWeight
			account.low = op.lowThreshold ?? account.low
			account.medium = op.medThreshold ?? account.medium
			account.high = op.highThreshold ?? account.high
		}
	}
	const server = {
		getAccount: (address: string) =>
			accounts.has(address)
				? Promise.resolve(new Account(address, "1"))
				: Promise.reject(new Error(`Account not found: ${address}`)),
		getLedgerEntries: (ledgerKey: xdr.LedgerKey) => {
			const address = StrKey.encodeEd25519PublicKey(
				ledgerKey.account().accountId().ed25519(),
			)
			const account = accounts.get(address)
			return Promise.resolve({
				entries:
					account === undefined ? [] : [{ val: entryOf(address, account) }],
			})
		},
		sendTransaction: (tx: Transaction) => {
			sent.push(tx)
			apply(tx)
			return Promise.resolve({
				status: "PENDING",
				hash: tx.hash().toString("hex"),
			})
		},
		pollTransaction: (hash: string) =>
			Promise.resolve({ status: "SUCCESS", txHash: hash }),
	} as unknown as MultisigServer
	return { server, sent, accounts, put }
}

const config = (governance: string): MainnetConfig => ({
	depositAsset: { code: "USDC", issuer: keyOf() },
	owner: governance,
	leftoverTo: keyOf(),
	wallets: [],
	roles: {
		manager: keyOf(),
		treasury: keyOf(),
		guardian: keyOf(),
		compliance: keyOf(),
		"compliance-backup": keyOf(),
		attester: keyOf(),
		custodian: keyOf(),
		"kyc-provider": keyOf(),
	},
})

const fileFor = (account: string, count = 3): MultisigFile => ({
	governance: {
		account,
		signers: Array.from({ length: count }, () => ({
			address: keyOf(),
			weight: 1,
		})),
		thresholds: { low: 2, medium: 2, high: 2 },
	},
})

function runOf(
	overrides: Partial<ApplyRun> & Pick<ApplyRun, "server" | "file" | "config">,
) {
	const log: string[] = []
	const saved: Array<[Authority, string]> = []
	const run: ApplyRun = {
		net: networkNamed("testnet"),
		setupKeys: [],
		deployed: false,
		send: false,
		env: {},
		confirm: () => undefined,
		saveAddress: (authority, address) => saved.push([authority, address]),
		log: (line) => log.push(line),
		...overrides,
	}
	return { run, log, saved }
}

describe("applyMultisig on an existing account", () => {
	const master = Keypair.random()
	const governance = master.publicKey()

	it("shows before and after and sends nothing without --send", async () => {
		const { server, sent } = fakeChain({ [governance]: {} })
		const { run, log } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
		})

		await applyMultisig(run)

		expect(sent).toEqual([])
		const text = log.join("\n")
		expect(text).toContain(
			"before: thresholds: low 0, medium 0, high 0; master key weight 1",
		)
		expect(text).toContain(
			"after:  thresholds: low 2, medium 2, high 2; master key weight 0",
		)
		expect(text).toContain("1.5000000 XLM more reserve")
		expect(text).toContain("dry run")
	})

	it("sends one transaction signed by the master and then verifies", async () => {
		const { server, sent, accounts } = fakeChain({ [governance]: {} })
		const { run, log } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: master.secret() },
		})

		await applyMultisig(run)

		expect(sent).toHaveLength(1)
		expect(log).toContain(`governance: sent ${sent[0]?.hash().toString("hex")}`)
		expect(sent[0]?.operations).toHaveLength(4)
		expect(sent[0]?.signatures).toHaveLength(1)
		expect(accounts.get(governance)).toMatchObject({
			masterWeight: 0,
			medium: 2,
			high: 2,
		})
	})

	it("asks for the secret before sending anything", async () => {
		const { server, sent } = fakeChain({ [governance]: {} })
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			send: true,
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			"set MULTISIG_SECRET_GOVERNANCE",
		)
		expect(sent).toEqual([])
	})

	it("asks for the mainnet confirmation before sending", async () => {
		const { server, sent } = fakeChain({ [governance]: {} })
		const { run } = runOf({
			net: networkNamed("mainnet"),
			server,
			config: config(governance),
			file: fileFor(governance),
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: master.secret() },
			confirm: () => {
				throw new Error("confirm first")
			},
		})

		await expect(applyMultisig(run)).rejects.toThrow("confirm first")
		expect(sent).toEqual([])
	})

	it("refuses a setup that breaks the policy", async () => {
		const { server, sent } = fakeChain({ [governance]: {} })
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance, 1),
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: master.secret() },
		})

		await expect(applyMultisig(run)).rejects.toThrow("losing the heaviest key")
		expect(sent).toEqual([])
	})

	it("never removes a signer the file does not name", async () => {
		const stray = keyOf()
		const { server, sent } = fakeChain({
			[governance]: { signers: [{ address: stray, weight: 1 }] },
		})
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: master.secret() },
		})

		await expect(applyMultisig(run)).rejects.toThrow(`the file does not name`)
		expect(sent).toEqual([])
	})

	it("refuses to change governance while a setup account exists", async () => {
		const setup = keyOf()
		const { server } = fakeChain({ [governance]: {}, [setup]: {} })
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			setupKeys: [setup],
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			"hand-over is not complete",
		)
	})

	it("fails when the setup account read errors instead of passing the guard", async () => {
		const setup = keyOf()
		const { server } = fakeChain({ [governance]: {} })
		const read = server.getLedgerEntries.bind(server)
		server.getLedgerEntries = (...keys) => {
			const [key] = keys
			const address = StrKey.encodeEd25519PublicKey(
				key?.account().accountId().ed25519() ?? Buffer.alloc(32),
			)
			return address === setup
				? Promise.reject(new Error("503 from the RPC"))
				: read(...keys)
		}
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			setupKeys: [setup],
		})

		await expect(applyMultisig(run)).rejects.toThrow("503 from the RPC")
	})

	it("counts only new signers in the reserve it asks for", async () => {
		const file = fileFor(governance)
		const entry = file.governance
		const [first, ...rest] = entry?.signers ?? []
		if (entry === undefined || first === undefined) throw new Error("no entry")
		entry.signers = [first, ...rest].map((signer) => ({ ...signer, weight: 2 }))
		entry.thresholds = { low: 4, medium: 4, high: 4 }
		const { server } = fakeChain({
			[governance]: { signers: [{ address: first.address, weight: 1 }] },
		})
		const { run, log } = runOf({ server, config: config(governance), file })

		await applyMultisig(run)

		expect(log.join("\n")).toContain("1.0000000 XLM more reserve")
	})

	it("asks for compliance-backup's secret under a name with underscores", async () => {
		const backup = Keypair.random()
		const { server, sent } = fakeChain({ [backup.publicKey()]: {} })
		const settings = config(governance)
		settings.roles["compliance-backup"] = backup.publicKey()
		const file: MultisigFile = {
			"compliance-backup": {
				...fileFor(backup.publicKey()).governance!,
				account: backup.publicKey(),
			},
		}
		const { run } = runOf({ server, config: settings, file, send: true })

		await expect(applyMultisig(run)).rejects.toThrow(
			"set MULTISIG_SECRET_COMPLIANCE_BACKUP",
		)
		expect(sent).toEqual([])
	})

	it("names the variable of a malformed secret before sending", async () => {
		const { server, sent } = fakeChain({ [governance]: {} })
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(governance),
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: "not a secret" },
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			"MULTISIG_SECRET_GOVERNANCE is not a valid Stellar secret key",
		)
		expect(sent).toEqual([])
	})

	it("skips the mainnet confirmation when nothing will be sent", async () => {
		const file = fileFor(governance)
		const entry = file.governance
		const { server, sent } = fakeChain({
			[governance]: {
				masterWeight: 0,
				low: 2,
				medium: 2,
				high: 2,
				signers: entry?.signers ?? [],
			},
		})
		const { run, log } = runOf({
			net: networkNamed("mainnet"),
			server,
			config: config(governance),
			file,
			send: true,
			confirm: () => {
				throw new Error("confirm first")
			},
		})

		await applyMultisig(run)

		expect(sent).toEqual([])
		expect(log.join("\n")).toContain("nothing to change")
	})

	it("still has a change for the right signers while the master key weighs", async () => {
		const file = fileFor(governance)
		const signers = file.governance?.signers ?? []
		const { server, sent } = fakeChain({
			[governance]: { masterWeight: 2, low: 2, medium: 2, high: 2, signers },
		})
		const { run, log } = runOf({ server, config: config(governance), file })

		await applyMultisig(run)

		expect(sent).toEqual([])
		expect(log).toContain(
			"governance: would be signed with MULTISIG_SECRET_GOVERNANCE",
		)
	})

	it.each([
		["a weight under the high threshold", 1, 2],
		["no weight", 0, 0],
	])(
		"refuses changes the master key cannot sign with %s",
		async (_, masterWeight, high) => {
			const signers = [keyOf(), keyOf()].map((address) => ({
				address,
				weight: 1,
			}))
			const { server } = fakeChain({
				[governance]: { masterWeight, low: high, medium: high, high, signers },
			})
			const { run } = runOf({
				server,
				config: config(governance),
				file: fileFor(governance),
			})

			await expect(applyMultisig(run)).rejects.toThrow(
				"its master key cannot reach the high threshold",
			)
		},
	)

	it("refuses an account that the configuration does not name", async () => {
		const other = keyOf()
		const { server } = fakeChain({ [governance]: {}, [other]: {} })
		const { run } = runOf({
			server,
			config: config(governance),
			file: fileFor(other),
		})

		await expect(applyMultisig(run)).rejects.toThrow("make them agree")
	})

	it("refuses an account that is already a multisig and has changes", async () => {
		const signers = [keyOf(), keyOf(), keyOf()].map((address) => ({
			address,
			weight: 1,
		}))
		const { server, sent } = fakeChain({
			[governance]: { masterWeight: 0, low: 2, medium: 2, high: 2, signers },
		})
		const file = fileFor(governance, 0)
		const entry = file.governance
		if (entry === undefined) throw new Error("no entry")
		entry.signers = [...signers, { address: keyOf(), weight: 2 }]
		entry.thresholds = { low: 3, medium: 3, high: 3 }
		const { run } = runOf({
			server,
			config: config(governance),
			file,
			send: true,
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			`governance: ${governance} is already a multisig: its master key cannot reach the high threshold, so change it with its signers (for example in Stellar Lab)`,
		)
		expect(sent).toEqual([])
	})

	it("leaves an already-multisig account with nothing to change", async () => {
		const signers = [keyOf(), keyOf(), keyOf()].map((address) => ({
			address,
			weight: 1,
		}))
		const { server, sent } = fakeChain({
			[governance]: { masterWeight: 0, low: 2, medium: 2, high: 2, signers },
		})
		const file = fileFor(governance, 0)
		const entry = file.governance
		if (entry === undefined) throw new Error("no entry")
		entry.signers = signers
		entry.thresholds = { low: 2, medium: 2, high: 2 }
		const { run, log } = runOf({
			server,
			config: config(governance),
			file,
			send: false,
		})

		await applyMultisig(run)

		expect(sent).toEqual([])
		expect(log.join("\n")).toContain("governance: nothing to send")
	})
})

describe("applyMultisig with create", () => {
	const funder = Keypair.random()
	const withFunder = { MULTISIG_FUNDER_SECRET: funder.secret() }

	it("funds, signs for the new account and writes its address", async () => {
		const { server, sent, accounts } = fakeChain({
			[funder.publicKey()]: {},
		})
		const { run, log, saved } = runOf({
			server,
			config: config(keyOf()),
			file: fileFor("create"),
			send: true,
			env: withFunder,
		})

		await applyMultisig(run)

		const [tx] = sent
		expect(tx?.operations[0]?.type).toBe("createAccount")
		expect(tx?.signatures).toHaveLength(2)
		expect(log).toContain(`governance: sent ${tx?.hash().toString("hex")}`)
		const [[authority, address]] = saved as [[Authority, string]]
		expect(authority).toBe("governance")
		expect(accounts.get(address)).toMatchObject({ masterWeight: 0, high: 2 })
	})

	it("names the XLM it needs in a dry run", async () => {
		const { server, sent } = fakeChain()
		const { run, log } = runOf({
			server,
			config: config(keyOf()),
			file: fileFor("create"),
			env: withFunder,
		})

		await applyMultisig(run)

		expect(sent).toEqual([])
		expect(log.join("\n")).toContain("needs 3.5000000 XLM from the funder")
	})

	describe("without a funder", () => {
		afterEach(() => vi.unstubAllGlobals())

		function faucet(put: (address: string, policy: object) => unknown) {
			const asked: string[] = []
			vi.stubGlobal("fetch", (url: string) => {
				const address = new URL(url).searchParams.get("addr") ?? ""
				asked.push(address)
				put(address, {})
				return Promise.resolve({ ok: true, status: 200, statusText: "OK" })
			})
			return asked
		}

		it("on testnet the faucet funds the account, which then signs its own setup", async () => {
			const { server, sent, accounts, put } = fakeChain()
			const asked = faucet(put)
			const { run, log, saved } = runOf({
				server,
				config: config(keyOf()),
				file: fileFor("create"),
				send: true,
			})

			await applyMultisig(run)

			const [[, address]] = saved as [[Authority, string]]
			expect(asked).toEqual([address])
			expect(sent).toHaveLength(1)
			const [tx] = sent
			expect(tx?.source).toBe(address)
			expect(tx?.operations.map((op) => op.type)).not.toContain("createAccount")
			expect(tx?.signatures).toHaveLength(1)
			expect(log).toContain(`governance: sent ${tx?.hash().toString("hex")}`)
			expect(accounts.get(address)).toMatchObject({ masterWeight: 0, high: 2 })
		})

		it("names the faucet account when its setup does not confirm", async () => {
			const { server, put } = fakeChain()
			const asked = faucet(put)
			server.pollTransaction = () =>
				Promise.resolve({ status: "NOT_FOUND" } as never)
			const { run, saved } = runOf({
				server,
				config: config(keyOf()),
				file: fileFor("create"),
				send: true,
			})

			const failed = applyMultisig(run)

			await expect(failed).rejects.toThrow(/ended NOT_FOUND/)
			await expect(failed).rejects.toThrow(
				`check ${asked[0]} on chain: if it has the signers`,
			)
			expect(saved).toEqual([])
		})

		it("on mainnet the funder stays required and nothing is sent", async () => {
			const { server, sent, put } = fakeChain()
			const asked = faucet(put)
			const { run } = runOf({
				net: networkNamed("mainnet"),
				server,
				config: config(keyOf()),
				file: fileFor("create"),
				send: true,
			})

			await expect(applyMultisig(run)).rejects.toThrow(
				"set MULTISIG_FUNDER_SECRET in the environment (secrets never go in arguments or files): nothing was sent",
			)
			expect(asked).toEqual([])
			expect(sent).toEqual([])
		})
	})

	it("names the account it created when the transaction does not confirm", async () => {
		const { server, accounts } = fakeChain({ [funder.publicKey()]: {} })
		server.pollTransaction = () =>
			Promise.resolve({ status: "NOT_FOUND" } as never)
		const { run, log, saved } = runOf({
			server,
			config: config(keyOf()),
			file: fileFor("create"),
			send: true,
			env: withFunder,
		})

		const failed = applyMultisig(run)

		await expect(failed).rejects.toThrow(/ended NOT_FOUND/)
		const created = [...accounts.keys()].find((a) => a !== funder.publicKey())
		expect(log.join("\n")).toContain(`creating ${created}`)
		await expect(failed).rejects.toThrow(
			`check ${created} on chain: if it has the signers, put it in place of "create" in the multisig file and in the roles file before any rerun, or the rerun creates a second account`,
		)
		expect(saved).toEqual([])
	})

	it("names the variable of a malformed funder secret", async () => {
		const { server, sent } = fakeChain()
		const { run } = runOf({
			server,
			config: config(keyOf()),
			file: fileFor("create"),
			send: true,
			env: { MULTISIG_FUNDER_SECRET: "nope" },
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			"MULTISIG_FUNDER_SECRET is not a valid Stellar secret key",
		)
		expect(sent).toEqual([])
	})

	it("refuses to create when the configuration already names a live account", async () => {
		const named = keyOf()
		const { server, sent } = fakeChain({
			[funder.publicKey()]: {},
			[named]: {},
		})
		const { run, saved } = runOf({
			server,
			config: config(named),
			file: fileFor("create"),
			send: true,
			env: withFunder,
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			`governance: "create" but the configuration already names ${named}, an account on testnet: name it in the multisig file instead, or remove it from the configuration to create a new one`,
		)
		expect(sent).toEqual([])
		expect(saved).toEqual([])
	})

	it("only runs before a deploy", async () => {
		const { server } = fakeChain()
		const { run } = runOf({
			server,
			config: config(keyOf()),
			file: fileFor("create"),
			deployed: true,
		})

		await expect(applyMultisig(run)).rejects.toThrow(
			"only runs before a deploy",
		)
	})
})

describe("verifyAuthorities", () => {
	it("names the authority and the rule of every failure and writes nothing", async () => {
		const governance = keyOf()
		const settings = config(governance)
		const good = twoOfThree()
		const { server, sent } = fakeChain({
			[governance]: good,
			[settings.roles.treasury]: { ...good, masterWeight: 1 },
			[settings.roles.guardian]: { ...good, low: 1, medium: 1, high: 2 },
			[settings.roles.attester]: good,
			[settings.roles.compliance]: good,
			[settings.roles["compliance-backup"]]: good,
		})

		const { problems } = await verifyAuthorities(
			networkNamed("testnet"),
			server,
			settings,
			[],
		)

		expect(problems).toEqual([
			expect.stringContaining("treasury: the master key has weight 1"),
		])
		expect(sent).toEqual([])
	})

	it("fails a single-key compliance-backup and passes one with the compliance policy", async () => {
		const governance = keyOf()
		const settings = config(governance)
		const backup = settings.roles["compliance-backup"]
		const good = twoOfThree()
		const single = { masterWeight: 1, low: 0, medium: 0, high: 0, signers: [] }
		const run = async (policy: Partial<AccountPolicy>) => {
			const { server } = fakeChain({ [backup]: policy })
			const { problems } = await verifyAuthorities(
				networkNamed("testnet"),
				server,
				settings,
				[],
				["compliance-backup"],
			)
			return problems
		}

		expect(await run(single)).toEqual([
			"compliance-backup: not a multisig: only the master key signs",
		])
		expect(await run(good)).toEqual([])
	})

	it("fails an authority that has no account", async () => {
		const governance = keyOf()
		const { server } = fakeChain()

		const { problems } = await verifyAuthorities(
			networkNamed("testnet"),
			server,
			config(governance),
			[],
		)

		expect(problems[0]).toContain(`governance: ${governance} is not an account`)
	})

	it("does not leave a double space when an address is empty", async () => {
		const { server } = fakeChain()

		const { problems } = await verifyAuthorities(
			networkNamed("testnet"),
			server,
			{ ...config(keyOf()), roles: { ...config(keyOf()).roles, guardian: "" } },
			[],
			["guardian"],
		)

		expect(problems).toEqual([
			"guardian: is not an account that exists on testnet",
		])
	})
})
