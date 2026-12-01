import {
	Account,
	Asset,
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
	mergeLeftover,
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

const configFor = (): MainnetConfig => ({
	depositAsset: { code: "USDC", issuer: usdcIssuer },
	owner: Keypair.random().publicKey(),
	leftoverTo: Keypair.random().publicKey(),
	wallets: [],
	roles: Object.fromEntries(
		ROLE_NAMES.map((name) => [name, Keypair.random().publicKey()]),
	) as Record<RoleName, string>,
})

const setupKeys = () => ({
	deployer: Keypair.random(),
	governance: Keypair.random(),
})

// Answers reads from a fixed ledger and records every read and transaction.
function fakeMainnet(balances: Map<string, bigint>) {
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
			const account = {
				balance: () => xdr.Int64.fromString(String(balance)),
			}
			return Promise.resolve({
				entries:
					balance === undefined ? [] : [{ val: { account: () => account } }],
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

		expect(await started).toBeUndefined()
		expect(sent).toEqual([])
		const text = log.join("\n")
		expect(text).toContain(keys.deployer.publicKey())
		expect(text).toContain(keys.governance.publicKey())
		expect(text).toContain(`USDC issued by ${usdcIssuer}`)
		expect(text).toContain(`its contract on mainnet ${usdc}`)
		for (const name of ROLE_NAMES) expect(text).toContain(config.roles[name])
		expect(text).toContain(config.leftoverTo)
		expect(text).toContain(`owner        ${config.owner}`)
		expect(text).toContain("350.0000000 XLM")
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

	it("a dry run prints what the configuration still lacks", async () => {
		const { server, sent } = fakeMainnet(new Map())
		const config = {
			...configFor(),
			depositAsset: { code: "", issuer: "" },
			leftoverTo: "",
		}

		const { started, log } = start(config, setupKeys(), server, true)

		expect(await started).toBeUndefined()
		expect(sent).toEqual([])
		expect(log.join("\n")).toMatch(/depositAsset.*\n.*leftoverTo/)
	})

	it("a dry run lists an asset with no contract at its id among the problems", async () => {
		const config = configFor()
		const { server, sent } = fakeMainnet(new Map([[config.leftoverTo, 1n]]))

		const { started, log } = start(config, setupKeys(), server, true, () =>
			Promise.resolve(undefined),
		)

		expect(await started).toBeUndefined()
		expect(sent).toEqual([])
		expect(log.join("\n")).toContain(`no contract at ${usdc}`)
	})

	it("an underfunded deployer stops the deploy before the first transaction", async () => {
		const keys = setupKeys()
		const config = configFor()
		const { server, sent } = fakeMainnet(fundedFor(keys, config, 100n))

		await expect(start(config, keys, server, false).started).rejects.toThrow(
			"pay it 250.0000000 XLM more",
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
			asset: { code: "USDC", issuer: usdcIssuer, contract: usdc },
		})
		expect(sent.map((tx) => tx.source)).toEqual([keys.deployer.publicKey()])
		expect(
			sent[0]?.operations.map(
				(op) => (op as Operation.CreateAccount).destination,
			),
		).toEqual([keys.governance.publicKey()])
	})
})

describe("runMainnet", () => {
	function run(
		dryRun: boolean,
		confirmation: {
			argv: string[]
			env: Record<string, string | undefined>
		} = CONFIRMED,
	) {
		const keys = setupKeys()
		const config = configFor()
		const fake = fakeMainnet(fundedFor(keys, config))
		const steps: string[] = []
		const plans: SetPlan[] = []
		const ran = runMainnet({
			net,
			...confirmation,
			commit: COMMIT,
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
			log: () => undefined,
			deploySet: (plan) => {
				steps.push(`deploy after ${fake.sent.length} sent`)
				plans.push(plan)
				return Promise.resolve()
			},
		})
		return { ran, keys, config, steps, plans, ...fake }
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

	it("a dry run never reaches the deploy", async () => {
		const { ran, steps, sent } = run(true, { argv: [], env: {} })

		await ran
		expect(steps).toEqual(["config", "keys"])
		expect(sent).toEqual([])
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
