import {
	Address,
	Keypair,
	nativeToScVal,
	scValToNative,
	StrKey,
	xdr,
	type rpc,
	type Transaction,
} from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import { ROLE_NAMES, type RoleName } from "./accounts.js"
import { type ContractName } from "./deployment.js"
import { rpcHandoverChain, scanProtocolAddresses } from "./handover-chain.js"
import {
	COMPLIANCE_HOOKS,
	setDifferences,
	WIND_DOWN_DELAY_SECS,
	type SetExpectation,
} from "./handover-comparison.js"
import { networkNamed } from "./network.js"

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

const roles = Object.fromEntries(
	ROLE_NAMES.map((name) => [name, Keypair.random().publicKey()]),
) as Record<RoleName, string>
const owner = Keypair.random().publicKey()
const issuerCode = Buffer.alloc(32, 0xaa)
const identityCode = Buffer.alloc(32, 0xbb)

const expected: SetExpectation = {
	contracts: C,
	asset: contractId(10),
	wasmHashes: {
		claim_issuer: issuerCode.toString("hex"),
		investor_identity: identityCode.toString("hex"),
	},
	roles,
	owner,
	setupKeys: [Keypair.random().publicKey(), Keypair.random().publicKey()],
	oracle: net.oracle,
	vault: net.vault,
}

// Values encoded with the SDK's own ScVal constructors, as a contract returns them.
const address = (value: string) => new Address(value).toScVal()
const addresses = (...values: string[]) => xdr.ScVal.scvVec(values.map(address))
const u32 = (value: number) => nativeToScVal(value, { type: "u32" })
const u64 = (value: bigint | number) => nativeToScVal(value, { type: "u64" })
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" })
const symbols = (...values: string[]) =>
	xdr.ScVal.scvVec(values.map((value) => xdr.ScVal.scvSymbol(value)))
const unitEnum = (variant: string) => symbols(variant)
const none = () => xdr.ScVal.scvVoid()
const empty = () => xdr.ScVal.scvVec([])

const oracleConfig = () =>
	nativeToScVal(
		{
			cooldown_secs: BigInt(net.oracle.cooldown_secs),
			freshness_duration: BigInt(net.oracle.freshness_duration),
			max_answer: BigInt(net.oracle.max_answer),
			max_down_bps: net.oracle.max_down_bps,
			max_up_bps: net.oracle.max_up_bps,
			min_answer: BigInt(net.oracle.min_answer),
		},
		{
			type: {
				cooldown_secs: ["symbol", "u64"],
				freshness_duration: ["symbol", "u64"],
				max_answer: ["symbol", "i128"],
				max_down_bps: ["symbol", "u32"],
				max_up_bps: ["symbol", "u32"],
				min_answer: ["symbol", "i128"],
			},
		},
	)

type Answer = xdr.ScVal | { error: string }

function roleViews(
	id: string,
	members: Record<string, string[]>,
): Array<[string, Answer]> {
	return [
		[`${id} get_existing_roles`, symbols(...Object.keys(members))],
		...Object.entries(members).flatMap(([role, holders]) => [
			[`${id} get_role_member_count ${role}`, u32(holders.length)] as [
				string,
				Answer,
			],
			...holders.map(
				(holder, index) =>
					[`${id} get_role_member ${role} ${index}`, address(holder)] as [
						string,
						Answer,
					],
			),
		]),
	]
}

/** Every view `facts()` reads, answered as a set the deploy left and the configuration names. */
function deployedViews(): Map<string, Answer> {
	const named = [
		...new Set([...Object.values(roles), owner, ...expected.setupKeys]),
	]
	return new Map<string, Answer>([
		...roleViews(C.async_vault, {
			manager: [roles.manager],
			treasury: [roles.treasury],
			guardian: [roles.guardian],
		}),
		[`${C.async_vault} custodian`, address(roles.custodian)],
		[`${C.async_vault} notice`, u64(net.vault.notice_secs)],
		[
			`${C.async_vault} min_epoch_duration`,
			u64(net.vault.min_epoch_duration_secs),
		],
		[`${C.async_vault} deposit_cap`, none()],
		[`${C.async_vault} wind_down_delay`, u64(WIND_DOWN_DELAY_SECS)],
		[`${C.async_vault} wind_down`, none()],
		[`${C.async_vault} paused`, xdr.ScVal.scvBool(false)],
		[`${C.async_vault} asset`, address(expected.asset)],
		[`${C.async_vault} share_token`, address(C.share_token)],
		[`${C.async_vault} oracle`, address(C.nav_oracle)],
		[`${C.async_vault} pending_changes`, empty()],
		...roleViews(C.nav_oracle, {
			attester: [roles.attester],
			guardian: [roles.guardian],
		}),
		[`${C.nav_oracle} vault`, address(C.async_vault)],
		[`${C.nav_oracle} config`, oracleConfig()],
		[`${C.nav_oracle} state`, unitEnum("Stale")],
		[`${C.nav_oracle} latest`, { error: "HostError: Error(Contract, #3006)" }],
		[`${C.nav_oracle} pending_changes`, empty()],
		...roleViews(C.share_token, {
			compliance: [roles.compliance, roles["compliance-backup"]],
			manager: [C.async_vault],
		}),
		[`${C.share_token} vault`, address(C.async_vault)],
		[`${C.share_token} compliance`, address(C.compliance)],
		[`${C.share_token} identity_verifier`, address(C.identity_verifier)],
		[`${C.share_token} total_supply`, i128(0n)],
		[`${C.share_token} paused`, xdr.ScVal.scvBool(false)],
		...named.map(
			(who) =>
				[`${C.share_token} is_frozen ${who}`, xdr.ScVal.scvBool(false)] as [
					string,
					Answer,
				],
		),
		[`${C.share_token} pending_changes`, empty()],
		[`${C.compliance} vault`, address(C.async_vault)],
		[`${C.compliance} linked_tokens`, addresses(C.share_token)],
		...COMPLIANCE_HOOKS.map(
			(hook) =>
				[`${C.compliance} get_modules_for_hook ${hook}`, empty()] as [
					string,
					Answer,
				],
		),
		[`${C.compliance} pending_changes`, empty()],
		[`${C.claim_topics} vault`, address(C.async_vault)],
		[`${C.claim_topics} get_claim_topics`, xdr.ScVal.scvVec([u32(1)])],
		[`${C.claim_topics} get_trusted_issuers`, addresses(C.claim_issuer)],
		[
			`${C.claim_topics} get_trusted_issuer_claim_topics ${C.claim_issuer}`,
			xdr.ScVal.scvVec([u32(1)]),
		],
		[`${C.claim_topics} issuer_wasm`, xdr.ScVal.scvBytes(issuerCode)],
		[`${C.claim_topics} pending_changes`, empty()],
		[`${C.identity_registry} vault`, address(C.async_vault)],
		[`${C.identity_registry} verifier`, address(C.identity_verifier)],
		[`${C.identity_registry} compliance`, address(roles.compliance)],
		[`${C.identity_registry} identity_wasm`, xdr.ScVal.scvBytes(identityCode)],
		[`${C.identity_registry} pending_changes`, empty()],
		[`${C.identity_verifier} vault`, address(C.async_vault)],
		[`${C.identity_verifier} identity_registry`, address(C.identity_registry)],
		[
			`${C.identity_verifier} claim_topics_and_issuers`,
			address(C.claim_topics),
		],
		[`${C.identity_verifier} pending_changes`, empty()],
		[`${C.sep40_feed} vault`, address(C.async_vault)],
		[`${C.sep40_feed} pending_changes`, empty()],
	])
}

const LATEST = 1_000
const WINDOW = 100

const END_OF_WINDOW = "4294967295"

const toid = (ledger: number) =>
	`${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${END_OF_WINDOW}`

interface FakeEvent {
	ledger: number
	name: string
	account: string
}

// Answers views by contract, function and arguments; scans events a window of ledgers at a time.
function fakeRpc(
	views: Map<string, Answer>,
	events: FakeEvent[] = [
		{ ledger: 5, name: "protocol_address_added", account: C.async_vault },
	],
	storage: xdr.LedgerKey[] = [],
) {
	const calls: string[] = []
	const server = {
		simulateTransaction(tx: Transaction) {
			const [operation] = tx.operations
			if (operation?.type !== "invokeHostFunction")
				throw new Error("not a call")
			const call = operation.func.invokeContract()
			const key = [
				Address.fromScAddress(call.contractAddress()).toString(),
				call.functionName().toString(),
				...call.args().map((arg) => [scValToNative(arg)].flat().join(" ")),
			].join(" ")
			calls.push(key)
			const answer = views.get(key)
			if (answer === undefined)
				return Promise.resolve({ error: `the fake has no view ${key}` })
			if (!(answer instanceof xdr.ScVal))
				return Promise.resolve({ error: answer.error })
			return Promise.resolve({
				result: { auth: [], retval: answer },
				latestLedger: LATEST,
			})
		},
		getLedgerEntries(...keys: xdr.LedgerKey[]) {
			const wanted = keys.map((key) => key.toXDR("base64"))
			return Promise.resolve({
				entries: storage
					.filter((key) => wanted.includes(key.toXDR("base64")))
					.map((key) => ({ key, val: {} })),
				latestLedger: LATEST,
			})
		},
		// A full page ends at its last event's id; a short one at the end of the window.
		getEvents(request: {
			startLedger?: number
			cursor?: string
			limit: number
		}) {
			const [toidPart = "0", indexPart = "0"] = (request.cursor ?? "").split(
				"-",
			)
			const cursorAt = Number(BigInt(toidPart) >> 32n)
			const windowEnd = indexPart === END_OF_WINDOW
			const from =
				request.cursor === undefined
					? (request.startLedger ?? 1)
					: windowEnd
						? cursorAt + 1
						: cursorAt
			const after =
				request.cursor === undefined || windowEnd ? -1 : Number(indexPart)
			const to = Math.min(from + WINDOW - 1, LATEST)
			const found = events
				.map((event, index) => ({ ...event, index }))
				.filter(
					(event) =>
						event.ledger >= from && event.ledger <= to && event.index > after,
				)
				.slice(0, request.limit)
			const last = found.at(-1)
			const full = found.length === request.limit && last !== undefined
			return Promise.resolve({
				latestLedger: LATEST,
				cursor: full
					? `${toid(last.ledger).split("-")[0]}-${last.index}`
					: toid(to),
				events: found.map((event) => ({
					ledger: event.ledger,
					topic: [xdr.ScVal.scvSymbol(event.name), address(event.account)],
				})),
			})
		},
	}
	return { server: server as unknown as rpc.Server, calls }
}

const factsFrom = (
	views: Map<string, Answer>,
	events?: FakeEvent[],
	storage?: xdr.LedgerKey[],
) =>
	rpcHandoverChain(net, fakeRpc(views, events, storage).server, C).facts(
		expected,
		1,
	)

describe("facts", () => {
	it("decodes every view a deploy leaves into what the comparison finds equal", async () => {
		const facts = await factsFrom(deployedViews())

		expect(setDifferences(facts, expected)).toEqual([])
		expect(facts.oracle).toMatchObject({
			paused: false,
			hasReport: false,
			cleared: false,
		})
		expect(facts.token).toMatchObject({
			compliance: C.compliance,
			identityVerifier: C.identity_verifier,
			paused: false,
			totalSupply: 0n,
		})
		expect(facts.topics.issuerWasm).toBe(issuerCode.toString("hex"))
		expect(facts.registry).toMatchObject({
			compliance: roles.compliance,
			identityWasm: identityCode.toString("hex"),
		})
		expect(facts.verifier).toMatchObject({
			registry: C.identity_registry,
			topics: C.claim_topics,
			protocolAddresses: [C.async_vault],
		})
	})

	it.each([
		[
			"a paused oracle",
			`${C.nav_oracle} state`,
			unitEnum("Paused"),
			"the oracle's NAV is paused",
		],
		[
			"a paused token",
			`${C.share_token} paused`,
			xdr.ScVal.scvBool(true),
			"the share token is paused",
		],
		[
			"a paused vault",
			`${C.async_vault} paused`,
			xdr.ScVal.scvBool(true),
			"the vault is paused",
		],
		[
			"another compliance contract on the token",
			`${C.share_token} compliance`,
			address(C.claim_issuer),
			"the share token's compliance contract is",
		],
		[
			"other issuer code",
			`${C.claim_topics} issuer_wasm`,
			xdr.ScVal.scvBytes(Buffer.alloc(32, 1)),
			"the claim topics' issuer code is",
		],
		[
			"other identity code",
			`${C.identity_registry} identity_wasm`,
			xdr.ScVal.scvBytes(Buffer.alloc(32, 2)),
			"the identity registry's identity code is",
		],
		[
			"another compliance authority on the registry",
			`${C.identity_registry} compliance`,
			address(owner),
			"the identity registry's compliance authority is",
		],
		[
			"another registry on the verifier",
			`${C.identity_verifier} identity_registry`,
			address(C.claim_issuer),
			"the identity verifier's registry is",
		],
		[
			"other topics on the verifier",
			`${C.identity_verifier} claim_topics_and_issuers`,
			address(C.claim_issuer),
			"the identity verifier's claim topics is",
		],
		[
			"a deposit cap",
			`${C.async_vault} deposit_cap`,
			i128(5n),
			'the vault\'s deposit cap is "5"',
		],
		[
			"a wind-down proposed",
			`${C.async_vault} wind_down`,
			nativeToScVal(
				{ active_at: 1n },
				{ type: { active_at: ["symbol", "u64"] } },
			),
			"the vault has a wind-down proposed",
		],
		[
			"no custodian",
			`${C.async_vault} custodian`,
			none(),
			"the vault's custodian is unset",
		],
		[
			"a report",
			`${C.nav_oracle} latest`,
			nativeToScVal(
				{ nav_per_share: 1n },
				{ type: { nav_per_share: ["symbol", "i128"] } },
			),
			"the oracle holds a report",
		],
		[
			"a frozen custodian",
			`${C.share_token} is_frozen ${roles.custodian}`,
			xdr.ScVal.scvBool(true),
			`the share token has ${roles.custodian} frozen`,
		],
		[
			"a compliance module",
			`${C.compliance} get_modules_for_hook Created`,
			addresses(owner),
			"compliance's Created modules are",
		],
	])("decodes %s into a difference", async (_, key, value, message) => {
		const views = deployedViews()
		views.set(key, value)

		const facts = await factsFrom(views)

		expect(setDifferences(facts, expected).join("\n")).toContain(message)
	})

	it("decodes an extra role holder read through the role enumeration", async () => {
		const views = deployedViews()
		for (const [key, value] of roleViews(C.nav_oracle, {
			attester: [roles.attester, owner],
			guardian: [roles.guardian],
		}))
			views.set(key, value)

		const facts = await factsFrom(views)

		expect(facts.oracle.roles["attester"]).toEqual([roles.attester, owner])
	})

	it("reads the oracle's cleared report from its storage entry", async () => {
		const cleared = xdr.LedgerKey.contractData(
			new xdr.LedgerKeyContractData({
				contract: new Address(C.nav_oracle).toScAddress(),
				key: symbols("Cleared"),
				durability: xdr.ContractDataDurability.persistent(),
			}),
		)

		const facts = await factsFrom(deployedViews(), undefined, [cleared])

		expect(facts.oracle.cleared).toBe(true)
	})

	it("refuses an oracle whose report cannot be read for another reason than none stored", async () => {
		const views = deployedViews()
		views.set(`${C.nav_oracle} latest`, {
			error: "HostError: Error(Contract, #3001)",
		})

		await expect(factsFrom(views)).rejects.toThrow("latest on")
	})

	it("fails loudly on a view the contract does not answer", async () => {
		const views = deployedViews()
		views.delete(`${C.identity_registry} verifier`)

		await expect(factsFrom(views)).rejects.toThrow("verifier on")
	})
})

describe("scanProtocolAddresses", () => {
	const verifier = C.identity_verifier
	const someone = Keypair.random().publicKey()
	const scan = (events: FakeEvent[], from = 1) =>
		scanProtocolAddresses(fakeRpc(new Map(), events).server, verifier, from)

	it("pages past empty windows to an address added only in the last one", async () => {
		expect(
			await scan([
				{ ledger: 5, name: "protocol_address_added", account: C.async_vault },
				{
					ledger: LATEST - 1,
					name: "protocol_address_added",
					account: someone,
				},
			]),
		).toEqual([C.async_vault, someone])
	})

	it("does not stop at a short page that is not the last window", async () => {
		expect(
			await scan([
				{ ledger: 150, name: "protocol_address_added", account: someone },
				{ ledger: 650, name: "protocol_address_added", account: C.async_vault },
			]),
		).toEqual([someone, C.async_vault])
	})

	it("reads on past a full page that ends in the latest ledger", async () => {
		const crowded = Array.from({ length: 200 }, () => ({
			ledger: LATEST,
			name: "protocol_address_added",
			account: C.async_vault,
		}))

		expect(
			await scan([
				...crowded,
				{ ledger: LATEST, name: "protocol_address_added", account: someone },
			]),
		).toEqual([C.async_vault, someone])
	})

	it("drops an address removed later", async () => {
		expect(
			await scan([
				{ ledger: 5, name: "protocol_address_added", account: someone },
				{ ledger: 400, name: "protocol_address_removed", account: someone },
			]),
		).toEqual([])
	})

	it("refuses a range it cannot read to the end", async () => {
		const stuck = {
			getEvents: () =>
				Promise.resolve({ latestLedger: LATEST, cursor: toid(50), events: [] }),
		}

		await expect(
			scanProtocolAddresses(stuck as unknown as rpc.Server, verifier, 1),
		).rejects.toThrow("could not be read to the end")
	})

	it("refuses through facts when the RPC no longer holds the deploy's ledgers", async () => {
		const { server } = fakeRpc(deployedViews())
		server.getEvents = () =>
			Promise.reject(
				new Error(
					"startLedger must be between the oldest ledger: 900 and the latest ledger: 1000",
				),
			)

		await expect(
			rpcHandoverChain(net, server, C).facts(expected, 1),
		).rejects.toThrow("cannot be listed from its events since ledger 1")
	})
})
