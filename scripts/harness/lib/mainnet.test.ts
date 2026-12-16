import {
	Account,
	Asset,
	AuthClawbackEnabledFlag,
	AuthImmutableFlag,
	AuthRequiredFlag,
	AuthRevocableFlag,
	Keypair,
	Networks,
	rpc,
	StrKey,
	xdr,
	type Operation,
	type Transaction,
} from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import { ROLE_NAMES, type RoleName } from "./accounts.js"
import { type SetPlan } from "./deployment.js"
import {
	confirmMainnet,
	configProblems,
	describeFixed,
	describeIssuerFlags,
	describeSettings,
	DryRunNotReadyError,
	issuerFlagsOf,
	mergeLeftover,
	readIssuerFlags,
	parseMainnetConfig,
	runMainnet,
	startMainnet,
	type AssetFacts,
	type MainnetConfig,
	type MainnetServer,
} from "./mainnet.js"
import { networkNamed } from "./network.js"

const net = networkNamed("mainnet")
const XLM = 10_000_000n
const COMMIT = "0123456789abcdef0123456789abcdef01234567"
const CONFIRMED = {
	argv: ["node", "deploy.ts", "--network", "mainnet"],
	env: { CONFIRM_MAINNET: COMMIT.slice(0, 8) },
}

const usdcIssuer = Keypair.random().publicKey()
const usdc = new Asset("USDC", usdcIssuer).contractId(Networks.PUBLIC)
const usdcFacts: AssetFacts = { name: `USDC:${usdcIssuer}`, decimals: 7 }

interface Multisig {
	thresholds: number[]
	signers: Array<{ key: string; weight: number }>
}

// The multisig account of each authority the mainnet gate reads, by address.
const multisigs = new Map<string, Multisig>()

const multisigFor = (guardian: boolean): Multisig => ({
	thresholds: guardian ? [0, 1, 1, 2] : [0, 2, 2, 2],
	signers: Array.from({ length: 3 }, () => ({
		key: Keypair.random().publicKey(),
		weight: 1,
	})),
})

const GATED = [
	"guardian",
	"treasury",
	"attester",
	"compliance",
	"compliance-backup",
] as const

const configFor = (): MainnetConfig => {
	const config: MainnetConfig = {
		depositAsset: { code: "USDC", issuer: usdcIssuer },
		owner: Keypair.random().publicKey(),
		leftoverTo: Keypair.random().publicKey(),
		wallets: [],
		roles: Object.fromEntries(
			ROLE_NAMES.map((name) => [name, Keypair.random().publicKey()]),
		) as Record<RoleName, string>,
	}
	for (const role of GATED)
		multisigs.set(config.roles[role], multisigFor(role === "guardian"))
	return config
}

const setupKeys = () => ({
	deployer: Keypair.random(),
	governance: Keypair.random(),
})

// An account entry as the network encodes it, decoded back from its XDR.
const accountEntryFor = (
	address: string,
	balance: bigint,
	flags = 0,
	multisig?: Multisig,
) =>
	xdr.LedgerEntryData.fromXDR(
		xdr.LedgerEntryData.account(
			new xdr.AccountEntry({
				accountId: Keypair.fromPublicKey(address).xdrAccountId(),
				balance: xdr.Int64.fromString(balance.toString()),
				seqNum: xdr.Int64.fromString("1"),
				numSubEntries: 0,
				inflationDest: null,
				flags,
				homeDomain: "",
				thresholds: Buffer.from(multisig?.thresholds ?? [1, 0, 0, 0]),
				signers: (multisig?.signers ?? []).map(
					({ key, weight }) =>
						new xdr.Signer({
							key: xdr.SignerKey.signerKeyTypeEd25519(
								Keypair.fromPublicKey(key).rawPublicKey(),
							),
							weight,
						}),
				),
				ext: new xdr.AccountEntryExt(0),
			}),
		).toXDR(),
	)

const USDC_FLAGS = AuthRevocableFlag | AuthClawbackEnabledFlag

// Answers reads from a fixed ledger and records every read and transaction.
function fakeMainnet(
	balances: Map<string, bigint>,
	issuers = new Map([[usdcIssuer, USDC_FLAGS]]),
) {
	const sent: Transaction[] = []
	const reads: string[] = []
	const missing = (address: string) =>
		Promise.reject(new Error(`Account not found: ${address}`))
	const server = {
		getLedgerEntries(key: xdr.LedgerKey) {
			const address = StrKey.encodeEd25519PublicKey(
				key.account().accountId().ed25519(),
			)
			reads.push(address)
			const balance = balances.get(address)
			const flags = issuers.get(address)
			const multisig = multisigs.get(address)
			return Promise.resolve({
				entries:
					balance === undefined && flags === undefined && multisig === undefined
						? []
						: [
								{
									val: accountEntryFor(address, balance ?? 0n, flags, multisig),
								},
							],
			})
		},
		getAccount(address: string) {
			reads.push(address)
			if (!balances.has(address)) return missing(address)
			return Promise.resolve(new Account(address, "1"))
		},
		getLatestLedger() {
			return Promise.resolve({ sequence: 1000 })
		},
		getNetwork() {
			return Promise.resolve({ passphrase: Networks.PUBLIC })
		},
		sendTransaction(tx: Transaction) {
			sent.push(tx)
			for (const op of tx.operations) {
				if (op.type === "createAccount") balances.set(op.destination, 0n)
			}
			return Promise.resolve({ status: "PENDING", hash: "hash" })
		},
		pollTransaction() {
			return Promise.resolve({ status: rpc.Api.GetTransactionStatus.SUCCESS })
		},
	}
	return { server: server as unknown as MainnetServer, sent, reads }
}

// The ledger's contracts by id; the configured USDC's contract unless told otherwise.
const contractsAt =
	(contracts: Record<string, AssetFacts> = { [usdc]: usdcFacts }) =>
	(id: string): Promise<AssetFacts | undefined> =>
		Promise.resolve(contracts[id])

function start(
	config: MainnetConfig,
	keys: ReturnType<typeof setupKeys>,
	server: MainnetServer,
	dryRun: boolean,
	assetAt = contractsAt(),
) {
	const log: string[] = []
	const started = startMainnet({
		net,
		config,
		keys,
		server,
		assetAt,
		dryRun,
		log: (line) => log.push(line),
	})
	return { started, log }
}

const fundedFor = (
	keys: ReturnType<typeof setupKeys>,
	config: MainnetConfig,
	deployerXlm = 400n,
) =>
	new Map([
		[keys.deployer.publicKey(), deployerXlm * XLM],
		[config.leftoverTo, 1n],
	])

describe("confirmMainnet", () => {
	const { argv, env } = CONFIRMED

	it("deploy refuses mainnet without the confirmation", () => {
		expect(() => confirmMainnet(argv, {}, COMMIT)).toThrow(
			"CONFIRM_MAINNET to the first eight characters of the checked-out commit",
		)
		expect(() =>
			confirmMainnet(argv, { CONFIRM_MAINNET: "fedcba98" }, COMMIT),
		).toThrow("CONFIRM_MAINNET does not match the checked-out commit")
		expect(() =>
			confirmMainnet(
				["node", "deploy.ts"],
				{ ...env, HARNESS_NETWORK: "mainnet" },
				COMMIT,
			),
		).toThrow("a mainnet deploy needs `--network mainnet`")
	})

	it("names the hand-over when the hand-over asks", () => {
		expect(() => confirmMainnet(argv, {}, COMMIT, "hand-over")).toThrow(
			"a mainnet hand-over asks you to set CONFIRM_MAINNET",
		)
		expect(() =>
			confirmMainnet(["node", "handover.ts"], env, COMMIT, "hand-over"),
		).toThrow("a mainnet hand-over needs `--network mainnet`")
	})

	it("lets a deploy run with both", () => {
		expect(() => confirmMainnet(argv, env, COMMIT)).not.toThrow()
	})
})

describe("startMainnet", () => {
	it("a dry run sends nothing", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(new Map([[config.leftoverTo, 1n]]))

		const { started, log } = start(config, keys, server, true)

		await expect(started).rejects.toBeInstanceOf(DryRunNotReadyError)
		expect(sent).toEqual([])
		const text = log.join("\n")
		expect(text).toContain(keys.deployer.publicKey())
		expect(text).toContain(keys.governance.publicKey())
		expect(text).toContain(`USDC issued by ${usdcIssuer}`)
		expect(text).toContain(`its contract on mainnet ${usdc}`)
		for (const name of ROLE_NAMES) expect(text).toContain(config.roles[name])
		expect(text).toContain(config.leftoverTo)
		expect(text).toContain(`owner        ${config.owner}`)
		expect(text).toContain("330.0000000 XLM")
	})

	it("a dry run reports a failed balance read instead of printing 0 XLM", async () => {
		const config = configFor()
		const { server, sent } = fakeMainnet(new Map([[config.leftoverTo, 1n]]))
		server.getLedgerEntries = () =>
			Promise.reject(new Error("503 from the RPC"))

		const { started, log } = start(config, setupKeys(), server, true)

		await expect(started).rejects.toThrow("503 from the RPC")
		expect(log).toEqual([])
		expect(sent).toEqual([])
	})

	it.each([true, false])(
		"throws, and does not pass the gate, when a gated authority's read errors (dry run %s)",
		async (dryRun) => {
			const keys = setupKeys()
			const config = configFor()
			const { server, sent } = fakeMainnet(fundedFor(keys, config))
			const read = server.getLedgerEntries.bind(server)
			server.getLedgerEntries = (ledgerKey: xdr.LedgerKey) =>
				StrKey.encodeEd25519PublicKey(
					ledgerKey.account().accountId().ed25519(),
				) === config.roles.treasury
					? Promise.reject(new Error("503 from the RPC"))
					: read(ledgerKey)

			const { started } = start(config, keys, server, dryRun)

			await expect(started).rejects.toThrow("503 from the RPC")
			expect(sent).toEqual([])
		},
	)

	it("a dry run prints what the configuration still lacks", async () => {
		const { server, sent } = fakeMainnet(new Map())
		const config = {
			...configFor(),
			depositAsset: { code: "", issuer: "" },
			leftoverTo: "",
		}

		const { started, log } = start(config, setupKeys(), server, true)

		await expect(started).rejects.toBeInstanceOf(DryRunNotReadyError)
		expect(sent).toEqual([])
		expect(log.join("\n")).toMatch(/depositAsset.*\n.*leftoverTo/)
	})

	it("a dry run names an unset authority once, not again from the multisig check", async () => {
		const { server } = fakeMainnet(new Map())
		const config = configFor()
		config.roles.guardian = ""

		const { started, log } = start(config, setupKeys(), server, true)

		await expect(started).rejects.toBeInstanceOf(DryRunNotReadyError)
		const text = log.join("\n")
		expect(text).toContain("roles.guardian is not an address")
		expect(text).not.toMatch(/guardian:\s+is not an account that exists/)
	})

	it("a dry run lists an asset with no contract at its id among the problems", async () => {
		const config = configFor()
		const { server, sent } = fakeMainnet(new Map([[config.leftoverTo, 1n]]))

		const { started, log } = start(config, setupKeys(), server, true, () =>
			Promise.resolve(undefined),
		)

		await expect(started).rejects.toBeInstanceOf(DryRunNotReadyError)
		expect(sent).toEqual([])
		expect(log.join("\n")).toContain(`no contract at ${usdc}`)
	})

	it("an underfunded deployer stops the deploy before the first transaction", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(fundedFor(keys, config, 100n))

		await expect(start(config, keys, server, false).started).rejects.toThrow(
			"pay it 230.0000000 XLM more",
		)
		expect(sent).toEqual([])
	})

	it("a deploy with no address for the deployer's leftover refuses to start", async () => {
		const keys = setupKeys()
		const config = { ...configFor(), leftoverTo: "" }
		const { server, sent } = fakeMainnet(fundedFor(keys, configFor()))

		await expect(start(config, keys, server, false).started).rejects.toThrow(
			"leftoverTo is not an account address",
		)
		expect(sent).toEqual([])
	})

	it("refuses role addresses the vault's constructor refuses", async () => {
		const keys = setupKeys()
		const config = configFor()
		config.roles.compliance = config.roles.treasury
		const { server, sent } = fakeMainnet(fundedFor(keys, config))

		await expect(start(config, keys, server, false).started).rejects.toThrow(
			"roles.compliance and roles.treasury are one address",
		)
		expect(sent).toEqual([])
	})

	it("refuses a role or the leftover's address equal to a setup key, before any read", async () => {
		const keys = setupKeys()
		const config = configFor()
		config.roles.treasury = keys.governance.publicKey()
		config.roles.manager = keys.deployer.publicKey()
		config.leftoverTo = keys.deployer.publicKey()
		const { server, sent, reads } = fakeMainnet(fundedFor(keys, config))
		const assetAt = (id: string) => {
			reads.push(id)
			return contractsAt()(id)
		}

		const refused = start(config, keys, server, false, assetAt).started

		await expect(refused).rejects.toThrow(
			"roles.treasury is a setup key the harness holds",
		)
		await expect(refused).rejects.toThrow(
			"roles.manager is a setup key the harness holds",
		)
		await expect(refused).rejects.toThrow("leftoverTo is a setup key")
		expect(reads).toEqual([])
		expect(sent).toEqual([])
	})

	it("refuses an asset whose contract is only found under another id", async () => {
		const keys = setupKeys()
		const config = configFor()
		const lookAlike = new Asset("USDC", usdcIssuer).contractId(Networks.TESTNET)
		const { server, sent } = fakeMainnet(fundedFor(keys, config))

		await expect(
			start(
				config,
				keys,
				server,
				false,
				contractsAt({ [lookAlike]: usdcFacts }),
			).started,
		).rejects.toThrow(`no contract at ${usdc}`)
		expect(sent).toEqual([])
	})

	it("refuses an asset whose contract names another issuer", async () => {
		const keys = setupKeys()
		const config = configFor()
		const other = Keypair.random().publicKey()
		const { server, sent } = fakeMainnet(fundedFor(keys, config))

		await expect(
			start(
				config,
				keys,
				server,
				false,
				contractsAt({ [usdc]: { name: `USDC:${other}`, decimals: 7 } }),
			).started,
		).rejects.toThrow(`names itself USDC:${other}, not USDC:${usdcIssuer}`)
		expect(sent).toEqual([])
	})

	it("refuses an asset whose decimals differ from the share token's", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(fundedFor(keys, config))

		await expect(
			start(
				config,
				keys,
				server,
				false,
				contractsAt({ [usdc]: { ...usdcFacts, decimals: 6 } }),
			).started,
		).rejects.toThrow("the asset has 6 decimals")
		expect(sent).toEqual([])
	})

	it("a funded deploy creates the governance account from the deployer, then starts", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(fundedFor(keys, config))

		const started = await start(config, keys, server, false).started

		expect(started).toEqual({
			startLedger: 1000,
			asset: {
				code: "USDC",
				issuer: usdcIssuer,
				contract: usdc,
				issuerFlags: {
					authRequired: false,
					authRevocable: true,
					authClawbackEnabled: true,
					authImmutable: false,
				},
			},
		})
		expect(sent.map((tx) => tx.source)).toEqual([keys.deployer.publicKey()])
		expect(
			sent[0]?.operations.map(
				(op) => (op as Operation.CreateAccount).destination,
			),
		).toEqual([keys.governance.publicKey()])
	})
})

describe("the deposit asset's issuer flags", () => {
	it.each([
		[0, []],
		[AuthRequiredFlag, ["authRequired"]],
		[AuthRevocableFlag, ["authRevocable"]],
		[AuthClawbackEnabledFlag, ["authClawbackEnabled"]],
		[AuthImmutableFlag, ["authImmutable"]],
		[
			15,
			["authRequired", "authRevocable", "authClawbackEnabled", "authImmutable"],
		],
	])("decodes flags %i from an encoded account entry", async (flags, set) => {
		const issuer = Keypair.random().publicKey()
		const { server } = fakeMainnet(new Map(), new Map([[issuer, flags]]))

		const read = await readIssuerFlags(server, issuer)

		expect(read).toEqual(issuerFlagsOf(flags))
		expect(
			Object.entries(read)
				.filter(([, on]) => on)
				.map(([flag]) => flag),
		).toEqual(set)
	})

	it("lists an issuer with no account, or one the RPC fails on, as a problem", async () => {
		const issuer = Keypair.random().publicKey()
		const { server } = fakeMainnet(new Map(), new Map())

		expect(await readIssuerFlags(server, issuer)).toBe(
			`the deposit asset's issuer ${issuer} has no account on mainnet, so its flags cannot be read`,
		)
		server.getLedgerEntries = () =>
			Promise.reject(new Error("503 from the RPC"))
		expect(await readIssuerFlags(server, issuer)).toContain(
			"could not be read (503 from the RPC)",
		)
	})

	it("a dry run prints one line per flag with what it lets the issuer do to the vault's balance", async () => {
		const config = configFor()
		const keys = setupKeys()
		const { server } = fakeMainnet(fundedFor(keys, config))

		const { started, log } = start(config, keys, server, true)

		await started
		const text = log.join("\n")
		expect(text).toContain(
			`the deposit asset's issuer ${usdcIssuer}; the kit removes none of these risks:`,
		)
		expect(text).toContain("  authorization required: not set.")
		expect(text).toContain(
			"  revocable: set. The issuer can freeze the vault's balance: every payment into or out of the vault, new deposits included",
		)
		expect(text).toContain(
			"  clawback enabled: set. The issuer can take asset out of the vault's balance",
		)
		expect(text).toContain(
			"  immutable: not set. The issuer can change these flags later",
		)
		expect(text).toContain("ready: the deploy would start now")
	})

	it("a real deploy prints the flags before its first transaction, records them, and refuses on none", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(
			fundedFor(keys, config),
			new Map([[usdcIssuer, 15]]),
		)
		const log: string[] = []
		let sentWhenPrinted = -1

		const started = await startMainnet({
			net,
			config,
			keys,
			server,
			assetAt: contractsAt(),
			dryRun: false,
			log: (line) => {
				if (line.startsWith("the deposit asset's issuer"))
					sentWhenPrinted = sent.length
				log.push(line)
			},
		})

		expect(sentWhenPrinted).toBe(0)
		const flagsAt = log.findIndex((line) =>
			line.startsWith("the deposit asset's issuer"),
		)
		expect(log.slice(flagsAt, flagsAt + 5)).toEqual(
			describeIssuerFlags(usdcIssuer, issuerFlagsOf(15)),
		)
		expect(started?.asset.issuerFlags).toEqual(issuerFlagsOf(15))
		expect(sent).toHaveLength(1)
	})

	it("an issuer with no account stops a real deploy and is listed in a dry run", async () => {
		const keys = setupKeys()
		const config = configFor()
		const noIssuer = fakeMainnet(fundedFor(keys, config), new Map())

		await expect(
			start(config, keys, noIssuer.server, false).started,
		).rejects.toThrow(`the deposit asset's issuer ${usdcIssuer} has no account`)
		expect(noIssuer.sent).toEqual([])

		const dry = start(
			config,
			keys,
			fakeMainnet(fundedFor(keys, config), new Map()).server,
			true,
		)
		await expect(dry.started).rejects.toBeInstanceOf(DryRunNotReadyError)
		expect(dry.log.join("\n")).toMatch(
			new RegExp(
				`not ready:\\n  the deposit asset's issuer ${usdcIssuer} has no account`,
			),
		)
	})
})

describe("what a dry run says before a real deploy", () => {
	it("lists a deployer short of funds among the reasons the deploy would not start", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(fundedFor(keys, config, 100n))

		const { started, log } = start(config, keys, server, true)

		await expect(started).rejects.toBeInstanceOf(DryRunNotReadyError)
		const text = log.join("\n")
		expect(text).toContain(
			`not ready:\n  the deployer ${keys.deployer.publicKey()} holds 100.0000000 XLM, and a mainnet deploy needs 330.0000000 XLM: pay it 230.0000000 XLM more`,
		)
		expect(text).not.toContain("the deploy would start now")
		expect(sent).toEqual([])
	})

	it("prints the whole report before raising DryRunNotReadyError when several problems exist", async () => {
		const keys = setupKeys()
		const config = { ...configFor(), leftoverTo: "" }
		multisigs.set(config.roles.guardian, {
			thresholds: [1, 0, 0, 0],
			signers: [],
		})
		const { server, sent } = fakeMainnet(
			new Map([[keys.deployer.publicKey(), 100n * XLM]]),
		)

		const { started, log } = start(config, keys, server, true, () =>
			Promise.resolve(undefined),
		)

		let caught: unknown
		try {
			await started
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(DryRunNotReadyError)
		const error = caught as DryRunNotReadyError
		expect(error.problems).toEqual(
			expect.arrayContaining([
				expect.stringContaining("leftoverTo is not an account address"),
				expect.stringContaining("guardian: not a multisig"),
				expect.stringContaining(`no contract at ${usdc}`),
				expect.stringContaining("pay it 230.0000000 XLM more"),
			]),
		)
		const text = log.join("\n")
		expect(text).toContain(`dry run of a deploy to ${net.name}`)
		expect(text).toContain(`owner        ${config.owner}`)
		expect(text).toContain("not ready:")
		for (const problem of error.problems) expect(text).toContain(`  ${problem}`)
		expect(text).not.toContain("the deploy would start now")
		expect(sent).toEqual([])
	})

	it("says the deploy would start now only when nothing stands in its way", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server } = fakeMainnet(fundedFor(keys, config))

		const { started, log } = start(config, keys, server, true)

		expect(await started).toBeUndefined()
		expect(log).toContain("ready: the deploy would start now")
		expect(log.join("\n")).not.toContain("not ready")
	})

	it("prints how many oracle and vault settings are the test network's, at the dry run and at a real deploy's start", async () => {
		const keys = setupKeys()
		const config = configFor()
		const count =
			"10 of 10 share token names and oracle and vault settings are the test network's values: check each before a real deploy"

		const dry = start(
			config,
			keys,
			fakeMainnet(fundedFor(keys, config)).server,
			true,
		)
		await dry.started
		const real = start(
			config,
			keys,
			fakeMainnet(fundedFor(keys, config)).server,
			false,
		)
		await real.started

		expect(dry.log).toContain(count)
		expect(real.log).toContain(count)
	})
})

describe("describeSettings", () => {
	const testnet = networkNamed("testnet")
	const marked = (lines: string[]) =>
		lines.filter((line) => line.endsWith("(the test network's value)"))

	it("marks every setting when all equal the test network's", () => {
		const lines = describeSettings(testnet, testnet)

		expect(marked(lines)).toHaveLength(8)
		expect(lines.at(-1)).toBe(
			"10 of 10 share token names and oracle and vault settings are the test network's values: check each before a real deploy",
		)
	})

	it("marks only the settings that equal the test network's", () => {
		const chosen = {
			...testnet,
			oracle: {
				...testnet.oracle,
				cooldown_secs: 600,
				freshness_duration: 86_400,
			},
		}

		const lines = describeSettings(chosen, testnet)

		expect(marked(lines)).toHaveLength(6)
		expect(lines).toContain("  oracle cooldown_secs 600")
		expect(lines).toContain(
			`  oracle max_up_bps ${testnet.oracle.max_up_bps} (the test network's value)`,
		)
		expect(lines.at(-1)).toBe(
			"8 of 10 share token names and oracle and vault settings are the test network's values: check each before a real deploy",
		)
	})

	it("marks none when none equal the test network's", () => {
		const chosen = {
			...testnet,
			oracle: {
				freshness_duration: 1,
				cooldown_secs: 2,
				max_up_bps: 3,
				max_down_bps: 4,
				min_answer: "5",
				max_answer: "6",
			},
			vault: { notice_secs: 7, min_epoch_duration_secs: 8 },
			shareToken: { name: "Ours", symbol: "OUR" },
		}

		const lines = describeSettings(chosen, testnet)

		expect(marked(lines)).toEqual([])
		expect(lines.at(-1)).toBe(
			"none of the 10 share token names and oracle and vault settings is the test network's value",
		)
	})
})

const COMPARED_BUILD = {
	refuse: false,
	message: "wasm from the container build of commit 0123, compared equal",
}
const UNCOMPARED_BUILD = {
	refuse: true,
	message: "the wasm was built on this machine and not compared",
}

describe("runMainnet", () => {
	function run(
		dryRun: boolean,
		confirmation: {
			argv: string[]
			env: Record<string, string | undefined>
		} = CONFIRMED,
		{ build = COMPARED_BUILD, uncommittedChanges = false } = {},
	) {
		const keys = setupKeys()
		const config = configFor()
		const fake = fakeMainnet(fundedFor(keys, config))
		const steps: string[] = []
		const plans: SetPlan[] = []
		const log: string[] = []
		const ran = runMainnet({
			net,
			...confirmation,
			commit: COMMIT,
			uncommittedChanges,
			build,
			dryRun,
			readConfig: () => {
				steps.push("config")
				return config
			},
			setupKeys: () => {
				steps.push("keys")
				return keys
			},
			server: fake.server,
			assetAt: contractsAt(),
			log: (line) => log.push(line),
			deploySet: (plan) => {
				steps.push(`deploy after ${fake.sent.length} sent`)
				plans.push(plan)
				return Promise.resolve()
			},
		})
		return { ran, keys, config, steps, plans, log, ...fake }
	}

	it("confirms before it reads the configuration or a key", async () => {
		const { ran, steps, reads, sent } = run(false, {
			argv: CONFIRMED.argv,
			env: {},
		})

		await expect(ran).rejects.toThrow("CONFIRM_MAINNET")
		expect(steps).toEqual([])
		expect(reads).toEqual([])
		expect(sent).toEqual([])
	})

	it("refuses an uncompared build after the source check and the confirmation, before it reads anything", async () => {
		const unconfirmed = run(
			false,
			{ argv: CONFIRMED.argv, env: {} },
			{ build: UNCOMPARED_BUILD },
		)
		const dirty = run(false, CONFIRMED, {
			build: UNCOMPARED_BUILD,
			uncommittedChanges: true,
		})
		const refused = run(false, CONFIRMED, { build: UNCOMPARED_BUILD })

		await expect(unconfirmed.ran).rejects.toThrow("CONFIRM_MAINNET")
		await expect(dirty.ran).rejects.toThrow(/uncommitted changes/)
		await expect(refused.ran).rejects.toThrow(UNCOMPARED_BUILD.message)
		expect(refused.steps).toEqual([])
		expect(refused.reads).toEqual([])
		expect(refused.sent).toEqual([])
	})

	it("a dry run lists an uncompared build among the reasons the deploy would not start", async () => {
		const { ran, log, sent } = run(
			true,
			{ argv: [], env: {} },
			{ build: UNCOMPARED_BUILD },
		)

		await expect(ran).rejects.toBeInstanceOf(DryRunNotReadyError)
		expect(log.join("\n")).toContain(
			`not ready:\n  ${UNCOMPARED_BUILD.message}`,
		)
		expect(log).not.toContain("ready: the deploy would start now")
		expect(sent).toEqual([])
	})

	it("says which compared build it uploads", async () => {
		const { ran, log } = run(true, { argv: [], env: {} })

		await ran
		expect(log).toContain(COMPARED_BUILD.message)
		expect(log).toContain("ready: the deploy would start now")
	})

	it("a dry run never reaches the deploy", async () => {
		const { ran, steps, sent } = run(true, { argv: [], env: {} })

		await ran
		expect(steps).toEqual(["config", "keys"])
		expect(sent).toEqual([])
	})

	it("a setup call that fails for lack of fees reports both setup accounts' balances and what to do", async () => {
		const keys = setupKeys()
		const config = configFor()
		const fake = fakeMainnet(fundedFor(keys, config))

		const ran = runMainnet({
			net,
			...CONFIRMED,
			commit: COMMIT,
			uncommittedChanges: false,
			build: COMPARED_BUILD,
			dryRun: false,
			readConfig: () => config,
			setupKeys: () => keys,
			server: fake.server,
			assetAt: contractsAt(),
			log: () => undefined,
			deploySet: () =>
				Promise.reject(
					new Error(
						'Sending the transaction to the network failed!\n{"status":"ERROR","errorResult":{"_switch":{"name":"txInsufficientBalance"}}}',
					),
				),
		})

		await expect(ran).rejects.toThrow(
			`the deployer account ${keys.deployer.publicKey()} holds 400.0000000 XLM; the governance account ${keys.governance.publicKey()} holds 0.0000000 XLM: the account that sent this transaction could not pay its fee. Pay it a few XLM from any wallet, then follow the harness README for a deploy that stopped half-way`,
		)
	})

	it("refuses a single-key guardian before anything is deployed", async () => {
		const { ran, config, steps, sent, plans } = run(false)
		multisigs.set(config.roles.guardian, {
			thresholds: [1, 0, 0, 0],
			signers: [],
		})

		await expect(ran).rejects.toThrow(
			/the deploy did not start:[\s\S]*guardian/,
		)
		expect(steps).not.toContain("deploy after 0 sent")
		expect(plans).toEqual([])
		expect(sent).toEqual([])
	})

	it("refuses a single-key compliance-backup before anything is deployed", async () => {
		const { ran, config, plans, sent } = run(false)
		multisigs.set(config.roles["compliance-backup"], {
			thresholds: [1, 0, 0, 0],
			signers: [],
		})

		await expect(ran).rejects.toThrow(
			/the deploy did not start:[\s\S]*compliance-backup: not a multisig/,
		)
		expect(plans).toEqual([])
		expect(sent).toEqual([])
	})

	it("refuses an authority that a setup key signs for", async () => {
		const { ran, keys, config, plans, sent } = run(false)
		const signers = multisigFor(false).signers
		signers[0] = { key: keys.deployer.publicKey(), weight: 1 }
		multisigs.set(config.roles.treasury, { thresholds: [0, 2, 2, 2], signers })

		await expect(ran).rejects.toThrow(
			/the deploy did not start:[\s\S]*is a setup key and a signer/,
		)
		expect(plans).toEqual([])
		expect(sent).toEqual([])
	})

	it("a dry run with a single-key guardian reports it and is not ready", async () => {
		const { ran, config, log, sent } = run(true, { argv: [], env: {} })
		multisigs.set(config.roles.guardian, {
			thresholds: [1, 0, 0, 0],
			signers: [],
		})

		await expect(ran).rejects.toBeInstanceOf(DryRunNotReadyError)
		const text = log.join("\n")
		expect(text).toMatch(/not ready:[\s\S]*guardian: not a multisig/)
		expect(text).not.toContain("the deploy would start now")
		expect(sent).toEqual([])
	})

	it("does not gate on the owner, which is converted after the hand-over", async () => {
		const { ran, config, plans } = run(false)

		await ran
		expect(multisigs.has(config.owner)).toBe(false)
		expect(plans).toHaveLength(1)
	})

	it("a confirmed deploy funds, deploys, then merges the deployer's leftover", async () => {
		const { ran, keys, config, steps, plans, sent } = run(false)

		await ran
		expect(steps).toEqual(["config", "keys", "deploy after 1 sent"])
		expect(plans[0]?.accounts.governance).toBe(keys.governance)
		expect(plans[0]?.accounts.manager.publicKey()).toBe(config.roles.manager)
		expect(plans[0]?.accounts.manager.canSign()).toBe(false)
		expect(sent.map((tx) => tx.operations[0]?.type)).toEqual([
			"createAccount",
			"accountMerge",
		])
	})
})

describe("mergeLeftover", () => {
	it("the deployer's leftover is merged into the address the owner named", async () => {
		const deployer = Keypair.random()
		const owner = Keypair.random().publicKey()
		const { server, sent } = fakeMainnet(
			new Map([
				[deployer.publicKey(), 20n * XLM],
				[owner, 1n],
			]),
		)

		await mergeLeftover(net, server, deployer, owner)

		expect(sent).toHaveLength(1)
		expect(sent[0]?.source).toBe(deployer.publicKey())
		expect(sent[0]?.operations).toEqual([
			expect.objectContaining({ type: "accountMerge", destination: owner }),
		])
	})
})

describe("configProblems", () => {
	it("refuses one address for compliance and its backup", () => {
		const config = configFor()
		config.roles["compliance-backup"] = config.roles.compliance

		expect(configProblems(config, setupKeys())).toEqual([
			"roles.compliance-backup is roles.compliance: the share token needs a second compliance holder",
		])
	})

	it("passes a complete configuration", () => {
		expect(configProblems(configFor(), setupKeys())).toEqual([])
	})
})

describe("parseMainnetConfig", () => {
	it("reads a missing value as empty, so the deploy names it", () => {
		const config = parseMainnetConfig('{ "roles": { "manager": "G" } }')

		expect(config.depositAsset).toEqual({ code: "", issuer: "" })
		expect(config.roles.manager).toBe("G")
		expect(config.roles.custodian).toBe("")
		expect(configProblems(config, setupKeys())).toContain(
			"roles.custodian is not an address",
		)
	})
})

describe("describeFixed", () => {
	const testnet = networkNamed("testnet")
	const fixed = {
		asset: { code: "USDC", issuer: usdcIssuer, id: usdc, decimals: 7 },
		claimIssuerOwner: Keypair.random().publicKey(),
	}

	it("lists the share token's name and symbol, marked when they are the test network's", () => {
		const lines = describeFixed(net, testnet, fixed)

		expect(lines).toContain(
			"  share token name Strata Vault USDC (the test network's value)",
		)
		expect(lines).toContain(
			"  share token symbol bvUSDC (the test network's value)",
		)
		expect(lines).toContain(
			`  deposit asset USDC issued by ${usdcIssuer}, its contract on mainnet ${usdc}, 7 decimals`,
		)
		expect(lines).toContain(
			`  claim issuer owner (roles.kyc-provider) ${fixed.claimIssuerOwner}`,
		)
	})

	it("does not mark a name and symbol that were changed", () => {
		const renamed = {
			...net,
			shareToken: { name: "Acme Treasury Fund", symbol: "ATF" },
		}

		const lines = describeFixed(renamed, testnet, fixed)

		expect(lines).toContain("  share token name Acme Treasury Fund")
		expect(lines).toContain("  share token symbol ATF")
		expect(describeSettings(renamed, testnet).at(-1)).toBe(
			"8 of 10 share token names and oracle and vault settings are the test network's values: check each before a real deploy",
		)
	})

	it("is printed by the dry run, and by a real deploy before its first transaction", async () => {
		const keys = setupKeys()
		const config = configFor()
		const heading =
			"fixed for good once the deploy runs; neither the setup key nor the owner can change these later:"

		const dry = start(
			config,
			keys,
			fakeMainnet(fundedFor(keys, config)).server,
			true,
		)
		await dry.started
		const fake = fakeMainnet(fundedFor(keys, config))
		const log: string[] = []
		let sentWhenPrinted = -1
		await startMainnet({
			net,
			config,
			keys,
			server: fake.server,
			assetAt: contractsAt(),
			dryRun: false,
			log: (line) => {
				if (line === heading) sentWhenPrinted = fake.sent.length
				log.push(line)
			},
		})

		expect(dry.log).toContain(heading)
		expect(dry.log).toContain(
			`  claim issuer owner (roles.kyc-provider) ${config.roles["kyc-provider"]}`,
		)
		expect(log).toContain(heading)
		expect(sentWhenPrinted).toBe(0)
	})
})

describe("the RPC the mainnet start reads", () => {
	it.each([true, false])(
		"refuses an RPC that serves testnet before reading or sending anything (dry run %s)",
		async (dryRun) => {
			const keys = setupKeys()
			const config = configFor()
			const fake = fakeMainnet(fundedFor(keys, config))
			fake.server.getNetwork = () =>
				Promise.resolve({
					passphrase: Networks.TESTNET,
				}) as ReturnType<MainnetServer["getNetwork"]>

			const { started, log } = start(config, keys, fake.server, dryRun)

			await expect(started).rejects.toThrow(
				`serves "${Networks.TESTNET}", not mainnet's "${Networks.PUBLIC}": nothing was read or sent. Check HARNESS_RPC_URL.`,
			)
			expect(fake.reads).toEqual([])
			expect(fake.sent).toEqual([])
			expect(log).toEqual([])
		},
	)
})

describe("the confirmation's wording", () => {
	it("names the command that asked, not the deploy", () => {
		expect(() =>
			confirmMainnet(
				CONFIRMED.argv,
				{ CONFIRM_MAINNET: "fedcba98" },
				COMMIT,
				"onboarding",
			),
		).toThrow(
			"check out the commit this onboarding should run from, and set it again",
		)
	})
})

describe("the leftover address's read", () => {
	it("reports an RPC failure instead of reading it as no account", async () => {
		const keys = setupKeys()
		const config = configFor()
		const fake = fakeMainnet(fundedFor(keys, config))
		const read = fake.server.getLedgerEntries.bind(fake.server)
		fake.server.getLedgerEntries = (...keys: xdr.LedgerKey[]) => {
			const address = StrKey.encodeEd25519PublicKey(
				keys[0]?.account().accountId().ed25519() ?? Buffer.alloc(32),
			)
			return address === config.leftoverTo
				? Promise.reject(new Error("503 from the RPC"))
				: read(...keys)
		}

		const { started } = start(config, keys, fake.server, true)

		await expect(started).rejects.toThrow("503 from the RPC")
	})
})
