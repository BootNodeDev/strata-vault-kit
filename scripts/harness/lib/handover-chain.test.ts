import {
	Account,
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
import {
	findReportPoster,
	rpcHandoverChain,
	scanProtocolAddresses,
} from "./handover-chain.js"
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
	value?: xdr.ScVal
	// The close time of the event's ledger, in seconds.
	closedAt?: number
}

// Answers views by contract, function and arguments; scans events a window of ledgers at a time.
function fakeRpc(
	views: Map<string, Answer>,
	events: FakeEvent[] = [
		{ ledger: 5, name: "protocol_address_added", account: C.async_vault },
	],
	storage: Array<[xdr.LedgerKey, xdr.LedgerEntryData?]> = [],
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
					.filter(([key]) => wanted.includes(key.toXDR("base64")))
					.map(([key, val]) => ({ key, val: val ?? {} })),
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
					value: event.value ?? xdr.ScVal.scvVoid(),
					ledgerClosedAt: new Date((event.closedAt ?? 0) * 1000).toISOString(),
				})),
			})
		},
	}
	return { server: server as unknown as rpc.Server, calls }
}

const factsFrom = (
	views: Map<string, Answer>,
	events?: FakeEvent[],
	storage?: Array<[xdr.LedgerKey, xdr.LedgerEntryData?]>,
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
			report: undefined,
			cleared: undefined,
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
				{
					accepted_at: 1n,
					expires_at: 2n,
					nav_per_share: 1n,
					proof_hash: Buffer.alloc(32, 1),
					proof_uri: "",
				},
				{
					type: {
						accepted_at: ["symbol", "u64"],
						expires_at: ["symbol", "u64"],
						nav_per_share: ["symbol", "i128"],
						proof_hash: ["symbol", "bytes"],
						proof_uri: ["symbol", "string"],
					},
				},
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

	const clearedKey = () =>
		xdr.LedgerKey.contractData(
			new xdr.LedgerKeyContractData({
				contract: new Address(C.nav_oracle).toScAddress(),
				key: symbols("Cleared"),
				durability: xdr.ContractDataDurability.persistent(),
			}),
		)
	const clearedEntry = (price: xdr.ScVal) =>
		xdr.LedgerEntryData.contractData(
			new xdr.ContractDataEntry({
				ext: new xdr.ExtensionPoint(0),
				contract: new Address(C.nav_oracle).toScAddress(),
				key: symbols("Cleared"),
				durability: xdr.ContractDataDurability.persistent(),
				val: xdr.ScVal.scvMap([
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("cleared_at"),
						val: u64(1_796_156_200n),
					}),
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("nav_per_share"),
						val: price,
					}),
				]),
			}),
		)

	it("reads the oracle's cleared mark, price and time, from its storage entry", async () => {
		const facts = await factsFrom(deployedViews(), undefined, [
			[clearedKey(), clearedEntry(i128(100_000_000_000_000n))],
		])

		expect(facts.oracle.cleared).toEqual({
			navPerShare: 100_000_000_000_000n,
			clearedAt: 1_796_156_200n,
		})
	})

	it("reads a cleared mark whose price was unknown", async () => {
		const facts = await factsFrom(deployedViews(), undefined, [
			[clearedKey(), clearedEntry(none())],
		])

		expect(facts.oracle.cleared).toEqual({
			navPerShare: undefined,
			clearedAt: 1_796_156_200n,
		})
	})

	const PROOF = Buffer.alloc(32, 0xab)
	// A `NavReport` as `latest` returns it, less any field named in `without`.
	const reportView = (without?: string) =>
		xdr.ScVal.scvMap(
			(
				[
					["accepted_at", u64(1_796_155_961n)],
					["expires_at", u64(1_796_159_561n)],
					["nav_per_share", i128(100_000_000_000_000n)],
					["proof_hash", xdr.ScVal.scvBytes(PROOF)],
					["proof_uri", xdr.ScVal.scvString("ipfs://proof")],
				] as Array<[string, xdr.ScVal]>
			)
				.filter(([key]) => key !== without)
				.map(
					([key, val]) =>
						new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val }),
				),
		)
	// A `nav_attested` event's body, as the oracle publishes it.
	const attested = (
		ledger: number,
		account: string,
		price = 100_000_000_000_000n,
		closedAt = 1_796_155_961,
	): FakeEvent => ({
		ledger,
		closedAt,
		name: "nav_attested",
		account,
		value: xdr.ScVal.scvMap([
			new xdr.ScMapEntry({
				key: xdr.ScVal.scvSymbol("expires_at"),
				val: u64(1_796_159_561n),
			}),
			new xdr.ScMapEntry({
				key: xdr.ScVal.scvSymbol("nav_per_share"),
				val: i128(price),
			}),
			new xdr.ScMapEntry({
				key: xdr.ScVal.scvSymbol("proof_hash"),
				val: xdr.ScVal.scvBytes(PROOF),
			}),
			new xdr.ScMapEntry({
				key: xdr.ScVal.scvSymbol("proof_uri"),
				val: xdr.ScVal.scvString("ipfs://proof"),
			}),
		]),
	})
	const withReport = () => {
		const views = deployedViews()
		views.set(`${C.nav_oracle} latest`, reportView())
		return views
	}

	it("reads the stored report's price, acceptance, expiry and proof", async () => {
		const facts = await factsFrom(withReport(), [])

		expect(facts.oracle.report).toEqual({
			navPerShare: 100_000_000_000_000n,
			acceptedAt: 1_796_155_961n,
			expiresAt: 1_796_159_561n,
			proofHash: PROOF.toString("hex"),
			proofUri: "ipfs://proof",
		})
	})

	it.each([
		"nav_per_share",
		"accepted_at",
		"expires_at",
		"proof_hash",
		"proof_uri",
	])(
		"fails on a stored report with no %s instead of reading it as 0",
		async (field) => {
			const views = deployedViews()
			views.set(`${C.nav_oracle} latest`, reportView(field))

			await expect(factsFrom(views, [])).rejects.toThrow(
				`the oracle's stored report has no ${field}`,
			)
		},
	)

	const setupKey = expected.setupKeys[0] ?? ""
	const stranger = Keypair.random().publicKey()

	it.each([
		[
			"the configured attester",
			roles.attester,
			"the configured attester;",
			false,
		],
		["a setup key", setupKey, "a setup key;", true],
		[
			"a stranger",
			stranger,
			"neither the configured attester nor a setup key;",
			true,
		],
	])(
		"traces the report to its poster from encoded events when the poster is %s",
		async (_, poster, standing, warned) => {
			const facts = await factsFrom(withReport(), [
				attested(3, roles.attester, 90_000_000_000_000n),
				attested(7, poster),
			])

			expect(facts.oracle.poster).toEqual({ account: poster, ledger: 7 })
			const text = setDifferences(facts, expected).join("\n")
			expect(text).toContain(`Posted by ${poster} at ledger 7: ${standing}`)
			expect(text.includes("was not posted by the configured attester")).toBe(
				warned,
			)
		},
	)

	it("tells two identical reports apart by the time the oracle accepted the stored one", async () => {
		const earlier = attested(
			3,
			roles.attester,
			100_000_000_000_000n,
			1_796_150_000,
		)
		const copy = attested(7, setupKey, 100_000_000_000_000n, 1_796_155_961)

		const both = await factsFrom(withReport(), [earlier, copy])
		const copyDropped = await factsFrom(withReport(), [earlier])

		expect(both.oracle.poster).toEqual({ account: setupKey, ledger: 7 })
		expect(copyDropped.oracle.poster).toEqual({
			unknown:
				"no nav_attested event from ledger 1 to the latest ledger carries this report's price, expiry and proof hash in a ledger that closed at its accepted-at time",
		})
	})

	it("says the poster is unknown when its event is outside the range read, and does not name the role holder as poster", async () => {
		const report = {
			navPerShare: 100_000_000_000_000n,
			acceptedAt: 1_796_155_961n,
			expiresAt: 1_796_159_561n,
			proofHash: PROOF.toString("hex"),
			proofUri: "ipfs://proof",
		}
		const { server } = fakeRpc(new Map(), [attested(3, stranger)])

		const poster = await findReportPoster(server, C.nav_oracle, 10, report)

		expect(poster).toEqual({
			unknown:
				"no nav_attested event from ledger 10 to the latest ledger carries this report's price, expiry and proof hash in a ledger that closed at its accepted-at time",
		})
		const facts = await factsFrom(withReport(), [attested(3, stranger)])
		expect(facts.oracle.poster).toEqual({ account: stranger, ledger: 3 })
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

describe("an offer the setup key cannot pay for", () => {
	it("reports the governance account's balance and says to run the hand-over again", async () => {
		const signer = Keypair.random()
		const insufficient = new xdr.TransactionResult({
			feeCharged: xdr.Int64.fromString("0"),
			result: xdr.TransactionResultResult.txInsufficientBalance(),
			ext: new xdr.TransactionResultExt(0),
		})
		const server = {
			getAccount: (address: string) =>
				Promise.resolve(new Account(address, "1")),
			prepareTransaction: (tx: Transaction) => Promise.resolve(tx),
			sendTransaction: () =>
				Promise.resolve({ status: "ERROR", errorResult: insufficient }),
			pollTransaction: () => Promise.reject(new Error("not reached")),
			getLedgerEntries: () =>
				Promise.resolve({
					entries: [
						{
							val: {
								account: () => ({
									balance: () => xdr.Int64.fromString("2000000"),
								}),
							},
						},
					],
				}),
		} as unknown as rpc.Server

		await expect(
			rpcHandoverChain(net, server, C).offer(signer, "nav_oracle", owner, 100),
		).rejects.toThrow(
			`the governance account ${signer.publicKey()} holds 0.2000000 XLM: the account that sent this transaction could not pay its fee. Pay it a few XLM from any wallet, then run the hand-over again`,
		)
	})
})
