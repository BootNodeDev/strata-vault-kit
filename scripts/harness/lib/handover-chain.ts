import {
	Account,
	Address,
	BASE_FEE,
	Contract,
	Keypair,
	nativeToScVal,
	rpc,
	scValToNative,
	TransactionBuilder,
	xdr,
} from "@stellar/stellar-sdk"
import { NULL_ACCOUNT } from "@stellar/stellar-sdk/contract"

import { submit, withBalanceNote } from "./accounts.js"
import { type ContractName } from "./deployment.js"
import {
	COMPLIANCE_HOOKS,
	namedAddresses,
	type ClearedMark,
	type ReportPoster,
	type RoleMembers,
	type SetExpectation,
	type SetFacts,
	type StoredReport,
} from "./handover-comparison.js"
import {
	GOVERNED,
	type GovernedName,
	type GovernedState,
	type HandoverChain,
	type TxStatus,
} from "./handover.js"
import { mergeLeftover } from "./mainnet.js"
import { type Network, type OracleConfig } from "./network.js"
import { readMaxEntryTtl } from "./ttl.js"

const EVENTS_PAGE = 200

// The oracle's NoRecord error (contracts/nav-oracle/src/lib.rs): `latest` with no report.
const NO_RECORD = "Error(Contract, #3006)"

// A storage key that is a unit enum variant, as OpenZeppelin's PendingAdmin and the oracle's Cleared.
const storageKey = (
	contractId: string,
	variant: string,
	durability: xdr.ContractDataDurability,
): xdr.LedgerKey =>
	xdr.LedgerKey.contractData(
		new xdr.LedgerKeyContractData({
			contract: new Address(contractId).toScAddress(),
			key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant)]),
			durability,
		}),
	)

// The oracle's `NavReport` and `ClearedReport`, as `scValToNative` reads them.
const storedReportOf = (value: unknown): StoredReport => {
	const report = (value ?? {}) as Record<string, unknown>
	const field = (name: string): unknown => {
		const found = report[name]
		if (found === undefined || found === null)
			throw new Error(`the oracle's stored report has no ${name}`)
		return found
	}
	return {
		navPerShare: BigInt(field("nav_per_share") as bigint),
		acceptedAt: BigInt(field("accepted_at") as bigint),
		expiresAt: BigInt(field("expires_at") as bigint),
		proofHash: hex(field("proof_hash")),
		proofUri: String(field("proof_uri")),
	}
}

const clearedMarkOf = (value: unknown): ClearedMark => {
	const mark = value as { nav_per_share?: bigint | null; cleared_at: bigint }
	return {
		navPerShare:
			mark.nav_per_share === null || mark.nav_per_share === undefined
				? undefined
				: BigInt(mark.nav_per_share),
		clearedAt: BigInt(mark.cleared_at),
	}
}

const pendingKey = (contractId: string): xdr.LedgerKey =>
	storageKey(contractId, "PendingAdmin", xdr.ContractDataDurability.temporary())

// An event cursor is a TOID; its high 32 bits are the ledger.
const cursorLedger = (cursor: string): number =>
	Number(BigInt(cursor.split("-")[0] ?? "0") >> 32n)

type EventsServer = Pick<rpc.Server, "getEvents">

// An RPC scans a bounded window of ledgers per call: a short page is not the end, the latest ledger is.
async function scanEvents(
	server: EventsServer,
	contractId: string,
	fromLedger: number,
	each: (event: rpc.Api.EventResponse) => void,
): Promise<void> {
	const filters = [{ type: "contract" as const, contractIds: [contractId] }]
	let cursor: string | undefined
	for (;;) {
		const page =
			cursor === undefined
				? await server.getEvents({
						startLedger: fromLedger,
						filters,
						limit: EVENTS_PAGE,
					})
				: await server.getEvents({ cursor, filters, limit: EVENTS_PAGE })
		for (const event of page.events) each(event)
		if (!page.cursor || page.cursor === cursor)
			throw new Error(
				`the events could not be read to the end: the RPC stopped at ${cursor ?? `ledger ${fromLedger}`} without a cursor to go on`,
			)
		const short = page.events.length < EVENTS_PAGE
		if (short && cursorLedger(page.cursor) >= page.latestLedger) return
		cursor = page.cursor
	}
}

export async function scanProtocolAddresses(
	server: EventsServer,
	verifier: string,
	fromLedger: number,
): Promise<string[]> {
	const current = new Set<string>()
	await scanEvents(server, verifier, fromLedger, (event) => {
		const [kind, account] = event.topic
		if (kind === undefined || account === undefined) return
		const name = scValToNative(kind) as string
		const who = scValToNative(account) as string
		if (name === "protocol_address_added") current.add(who)
		if (name === "protocol_address_removed") current.delete(who)
	})
	return [...current]
}

/** Who posted the stored report: the `nav_attested` event with its price, expiry and proof, in the ledger that closed at its accepted-at time. */
export async function findReportPoster(
	server: EventsServer,
	oracle: string,
	fromLedger: number,
	report: StoredReport,
): Promise<ReportPoster> {
	let found: ReportPoster | undefined
	await scanEvents(server, oracle, fromLedger, (event) => {
		const [kind, attester] = event.topic
		if (kind === undefined || attester === undefined) return
		if (scValToNative(kind) !== "nav_attested") return
		const body = scValToNative(event.value) as Record<string, unknown>
		if (
			BigInt(body["nav_per_share"] as bigint) === report.navPerShare &&
			BigInt(body["expires_at"] as bigint) === report.expiresAt &&
			hex(body["proof_hash"]) === report.proofHash &&
			BigInt(Math.floor(Date.parse(event.ledgerClosedAt) / 1000)) ===
				report.acceptedAt
		)
			found = {
				account: scValToNative(attester) as string,
				ledger: event.ledger,
			}
	})
	return (
		found ?? {
			unknown: `no nav_attested event from ledger ${fromLedger} to the latest ledger carries this report's price, expiry and proof hash in a ledger that closed at its accepted-at time`,
		}
	)
}

const accountKey = (address: string): xdr.LedgerKey =>
	xdr.LedgerKey.account(
		new xdr.LedgerKeyAccount({
			accountId: Keypair.fromPublicKey(address).xdrAccountId(),
		}),
	)

const symbol = (name: string) => xdr.ScVal.scvSymbol(name)
const u32 = (value: number) => nativeToScVal(value, { type: "u32" })
const address = (value: string) => new Address(value).toScVal()
const hex = (value: unknown) => Buffer.from(value as Uint8Array).toString("hex")
const optional = <T>(value: unknown): T | undefined =>
	value === null || value === undefined ? undefined : (value as T)

function resultCode(response: rpc.Api.GetFailedTransactionResponse): string {
	try {
		const result = response.resultXdr.result()
		const code = result.switch().name
		const [first] = result.results?.() ?? []
		const inner = first?.tr()
		return inner === undefined
			? code
			: `${code}, ${inner.switch().name}: ${inner.value()?.switch().name ?? ""}`
	} catch {
		return "failed, result unreadable"
	}
}

/** A read-only call, simulated from no account: its value, or the contract's error. */
export async function simulateCall(
	net: Network,
	server: Pick<rpc.Server, "simulateTransaction">,
	contractId: string,
	fn: string,
	args: xdr.ScVal[] = [],
): Promise<{ value: unknown } | { error: string }> {
	const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
		fee: BASE_FEE,
		networkPassphrase: net.passphrase,
	})
		.addOperation(new Contract(contractId).call(fn, ...args))
		.setTimeout(30)
		.build()
	const simulation = await server.simulateTransaction(tx)
	if (rpc.Api.isSimulationError(simulation)) return { error: simulation.error }
	const retval = simulation.result?.retval
	return { value: retval === undefined ? undefined : scValToNative(retval) }
}

export async function transactionStatus(
	server: Pick<rpc.Server, "getTransaction">,
	hash: string,
): Promise<TxStatus> {
	const response = await server.getTransaction(hash)
	if (response.status === rpc.Api.GetTransactionStatus.SUCCESS)
		return { kind: "success" }
	if (response.status === rpc.Api.GetTransactionStatus.FAILED)
		return { kind: "failed", result: resultCode(response) }
	return { kind: "pending" }
}

// Reads the entry itself, so a failed read throws instead of reading as "no account".
export async function accountExists(
	server: Pick<rpc.Server, "getLedgerEntries">,
	address: string,
): Promise<boolean> {
	const { entries } = await server.getLedgerEntries(accountKey(address))
	return entries.length > 0
}

/** The hand-over's reads and sends, through one RPC server. */
export function rpcHandoverChain(
	net: Network,
	server: rpc.Server,
	contracts: Record<ContractName, string>,
): HandoverChain {
	const ids = Object.fromEntries(
		GOVERNED.map((name) => [name, contracts[name]]),
	) as Record<GovernedName, string>

	const call = (
		source: Account,
		contractId: string,
		fn: string,
		args: xdr.ScVal[] = [],
	) =>
		new TransactionBuilder(source, {
			fee: BASE_FEE,
			networkPassphrase: net.passphrase,
		}).addOperation(new Contract(contractId).call(fn, ...args))

	const simulate = (contractId: string, fn: string, args: xdr.ScVal[] = []) =>
		simulateCall(net, server, contractId, fn, args)

	async function view(
		contractId: string,
		fn: string,
		args: xdr.ScVal[] = [],
	): Promise<unknown> {
		const answer = await simulate(contractId, fn, args)
		if ("error" in answer)
			throw new Error(`${fn} on ${contractId} failed: ${answer.error}`)
		return answer.value
	}

	async function pendingOffer(contractId: string) {
		const [entry] = (await server.getLedgerEntries(pendingKey(contractId)))
			.entries
		if (entry === undefined) return undefined
		const { address: to, live_until_ledger } = scValToNative(
			entry.val.contractData().val(),
		) as { address: string; live_until_ledger: number }
		return { to, liveUntil: live_until_ledger }
	}

	async function readContract(name: GovernedName): Promise<GovernedState> {
		const admin = await view(ids[name], "get_admin")
		return {
			admin: typeof admin === "string" ? admin : undefined,
			offer: await pendingOffer(ids[name]),
			setupOpen: (await view(ids[name], "setup_open")) === true,
		}
	}

	async function roleMembers(contractId: string): Promise<RoleMembers> {
		const roles = (await view(contractId, "get_existing_roles")) as string[]
		const members: RoleMembers = {}
		for (const role of roles) {
			const count = Number(
				await view(contractId, "get_role_member_count", [symbol(role)]),
			)
			if (count === 0) continue
			members[role] = []
			for (let index = 0; index < count; index += 1) {
				members[role].push(
					(await view(contractId, "get_role_member", [
						symbol(role),
						u32(index),
					])) as string,
				)
			}
		}
		return members
	}

	const pendingCount = async (contractId: string) =>
		((await view(contractId, "pending_changes")) as unknown[]).length

	async function facts(
		expected: SetExpectation,
		fromLedger: number,
	): Promise<SetFacts> {
		const c = expected.contracts
		const vaultOf = async (id: string) =>
			optional<string>(await view(id, "vault"))
		let protocol: string[]
		try {
			protocol = await scanProtocolAddresses(
				server,
				c.identity_verifier,
				fromLedger,
			)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			throw new Error(
				`the identity verifier's protocol addresses cannot be listed from its events since ledger ${fromLedger} (${message}). Point HARNESS_RPC_URL at an RPC that keeps the deploy's ledgers, and run again.`,
			)
		}
		const frozen: string[] = []
		for (const candidate of namedAddresses(expected)) {
			if (
				(await view(c.share_token, "is_frozen", [address(candidate)])) === true
			)
				frozen.push(candidate)
		}
		const config = (await view(c.nav_oracle, "config")) as Record<
			string,
			bigint | number
		>
		const oracleConfig: OracleConfig = {
			freshness_duration: Number(config["freshness_duration"]),
			cooldown_secs: Number(config["cooldown_secs"]),
			max_up_bps: Number(config["max_up_bps"]),
			max_down_bps: Number(config["max_down_bps"]),
			min_answer: String(config["min_answer"]),
			max_answer: String(config["max_answer"]),
		}
		// A unit enum reads back as a one-element array: ["Paused"].
		const [state] = (await view(c.nav_oracle, "state")) as [string]
		const latest = await simulate(c.nav_oracle, "latest")
		if ("error" in latest && !latest.error.includes(NO_RECORD))
			throw new Error(`latest on ${c.nav_oracle} failed: ${latest.error}`)
		const report = "error" in latest ? undefined : storedReportOf(latest.value)
		let poster: ReportPoster | undefined
		if (report !== undefined) {
			try {
				poster = await findReportPoster(
					server,
					c.nav_oracle,
					fromLedger,
					report,
				)
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error)
				throw new Error(
					`the oracle's stored report cannot be traced to its poster from the oracle's events since ledger ${fromLedger} (${message}). Point HARNESS_RPC_URL at an RPC that keeps the deploy's ledgers, and run again.`,
				)
			}
		}
		const [cleared] = (
			await server.getLedgerEntries(
				storageKey(
					c.nav_oracle,
					"Cleared",
					xdr.ContractDataDurability.persistent(),
				),
			)
		).entries
		const issuers = (await view(
			c.claim_topics,
			"get_trusted_issuers",
		)) as string[]
		const issuerTopics: Record<string, number[]> = {}
		for (const issuer of issuers) {
			issuerTopics[issuer] = (await view(
				c.claim_topics,
				"get_trusted_issuer_claim_topics",
				[address(issuer)],
			)) as number[]
		}
		const modules = Object.fromEntries(
			await Promise.all(
				COMPLIANCE_HOOKS.map(async (hook) => [
					hook,
					(await view(c.compliance, "get_modules_for_hook", [
						xdr.ScVal.scvVec([symbol(hook)]),
					])) as string[],
				]),
			),
		) as SetFacts["compliance"]["modules"]
		return {
			vault: {
				roles: await roleMembers(c.async_vault),
				custodian: optional(await view(c.async_vault, "custodian")),
				notice: BigInt((await view(c.async_vault, "notice")) as bigint),
				minEpochDuration: optional(
					await view(c.async_vault, "min_epoch_duration"),
				),
				depositCap: optional(await view(c.async_vault, "deposit_cap")),
				windDownDelay: BigInt(
					(await view(c.async_vault, "wind_down_delay")) as bigint,
				),
				windDownProposed:
					optional(await view(c.async_vault, "wind_down")) !== undefined,
				paused: (await view(c.async_vault, "paused")) === true,
				asset: (await view(c.async_vault, "asset")) as string,
				shareToken: (await view(c.async_vault, "share_token")) as string,
				oracle: (await view(c.async_vault, "oracle")) as string,
				pendingChanges: await pendingCount(c.async_vault),
			},
			oracle: {
				roles: await roleMembers(c.nav_oracle),
				vault: await vaultOf(c.nav_oracle),
				config: oracleConfig,
				paused: state === "Paused",
				report,
				poster,
				cleared:
					cleared === undefined
						? undefined
						: clearedMarkOf(scValToNative(cleared.val.contractData().val())),
				pendingChanges: await pendingCount(c.nav_oracle),
			},
			token: {
				roles: await roleMembers(c.share_token),
				vault: await vaultOf(c.share_token),
				compliance: (await view(c.share_token, "compliance")) as string,
				identityVerifier: (await view(
					c.share_token,
					"identity_verifier",
				)) as string,
				totalSupply: BigInt(
					(await view(c.share_token, "total_supply")) as bigint,
				),
				paused: (await view(c.share_token, "paused")) === true,
				frozen,
				pendingChanges: await pendingCount(c.share_token),
			},
			compliance: {
				vault: await vaultOf(c.compliance),
				linkedTokens: (await view(c.compliance, "linked_tokens")) as string[],
				modules,
				pendingChanges: await pendingCount(c.compliance),
			},
			topics: {
				vault: await vaultOf(c.claim_topics),
				topics: (await view(c.claim_topics, "get_claim_topics")) as number[],
				issuers,
				issuerTopics,
				issuerWasm: hex(await view(c.claim_topics, "issuer_wasm")),
				pendingChanges: await pendingCount(c.claim_topics),
			},
			registry: {
				vault: await vaultOf(c.identity_registry),
				verifier: (await view(c.identity_registry, "verifier")) as string,
				compliance: (await view(c.identity_registry, "compliance")) as string,
				identityWasm: hex(await view(c.identity_registry, "identity_wasm")),
				pendingChanges: await pendingCount(c.identity_registry),
			},
			verifier: {
				vault: await vaultOf(c.identity_verifier),
				registry: (await view(
					c.identity_verifier,
					"identity_registry",
				)) as string,
				topics: (await view(
					c.identity_verifier,
					"claim_topics_and_issuers",
				)) as string,
				protocolAddresses: protocol,
				pendingChanges: await pendingCount(c.identity_verifier),
			},
			feed: {
				vault: await vaultOf(c.sep40_feed),
				pendingChanges: await pendingCount(c.sep40_feed),
			},
		}
	}

	return {
		contracts: ids,

		async passphrase() {
			return (await server.getNetwork()).passphrase
		},

		async read() {
			const ledger = (await server.getLatestLedger()).sequence
			const states: Partial<Record<GovernedName, GovernedState>> = {}
			// One read at a time, to stay gentle with a public RPC.
			for (const name of GOVERNED) states[name] = await readContract(name)
			return {
				ledger,
				contracts: states as Record<GovernedName, GovernedState>,
			}
		},

		readContract,

		maxEntryTtl: () => readMaxEntryTtl(server),

		async offer(signer, contract, to, liveUntil) {
			const source = await server.getAccount(signer.publicKey())
			const tx = call(source, ids[contract], "transfer_admin_role", [
				address(to),
				u32(liveUntil),
			])
				.setTimeout(60)
				.build()
			const prepared = await server.prepareTransaction(tx)
			prepared.sign(signer)
			await withBalanceNote(
				server,
				[["governance", signer.publicKey()]],
				"run the hand-over again",
				() => submit(server, prepared),
			)
		},

		async prepare(action, owner, validSeconds) {
			const source = await server.getAccount(owner)
			const fn =
				action.kind === "accept" ? "accept_admin_transfer" : "finish_setup"
			const tx = call(source, ids[action.contract], fn)
				.setTimeout(validSeconds)
				.build()
			return (await server.prepareTransaction(tx)).toXDR()
		},

		status: (hash) => transactionStatus(server, hash),

		facts,

		async health() {
			return (await view(ids.async_vault, "health")) as Record<string, unknown>
		},

		exists: (account) => accountExists(server, account),

		merge(from, to) {
			return mergeLeftover(net, server, from, to)
		},
	}
}
