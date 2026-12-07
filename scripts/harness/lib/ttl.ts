import { xdr, type rpc } from "@stellar/stellar-sdk"

import { rpcArgs, stellar, type Rpc } from "./cli.js"
import { type NetworkName } from "./network.js"

export const DAY_LEDGERS = 17_280

/** Thirty days of five-second ledgers: the same length the contracts extend to on use. */
export const EXTEND_LEDGERS = 30 * DAY_LEDGERS

// Both public networks' maximum entry lifetime (180 days), for checking flags before any network is asked.
export const MAX_ENTRY_TTL_LEDGERS = 3_110_400

// Mainnet's new entries start with 120 days.
const DEFAULT_DAYS: Record<NetworkName, number> = {
	local: 30,
	testnet: 30,
	mainnet: 120,
}

/** Refuses an extension past `maxEntryTtl`: a live-until ledger may be at most that many ledgers, less one, ahead. */
export function withinLifetime(ledgers: number, maxEntryTtl: number): number {
	const most = maxEntryTtl - 1
	if (ledgers > most)
		throw new Error(
			`an extension of ${ledgers / DAY_LEDGERS} days (${ledgers} ledgers) is past the network's maximum entry lifetime of ${maxEntryTtl} ledgers: at most ${Math.floor(most / DAY_LEDGERS)} days`,
		)
	return ledgers
}

/** How far `extend` reaches on `network`, refused past the public networks' maximum. */
export function extendLedgers(
	network: NetworkName,
	days = DEFAULT_DAYS[network],
): number {
	if (!Number.isInteger(days) || days <= 0)
		throw new Error(`--days takes a whole number of days above 0, not ${days}`)
	return withinLifetime(days * DAY_LEDGERS, MAX_ENTRY_TTL_LEDGERS)
}

/** The network's own maximum entry lifetime, from its state archival settings. */
export async function readMaxEntryTtl(
	server: Pick<rpc.Server, "getLedgerEntries">,
): Promise<number> {
	const key = xdr.LedgerKey.configSetting(
		new xdr.LedgerKeyConfigSetting({
			configSettingId: xdr.ConfigSettingId.configSettingStateArchival(),
		}),
	)
	const [entry] = (await server.getLedgerEntries(key)).entries
	if (entry === undefined)
		throw new Error("the network did not answer its state archival settings")
	return entry.val.configSetting().stateArchivalSettings().maxEntryTtl()
}

export type Entry = { id: string } | { wasmHash: string } | PendingEntry

/** A specific persistent entry in a contract's own storage, by its key. */
export interface PendingEntry {
	id: string
	keyXdr: string
}

export type Runner = (args: readonly string[]) => Promise<string>

/** What a ledger entry fetch found: live or archived, and its instance if any. */
export interface Inspection {
	archived: boolean
	found: boolean
	instance: xdr.ScContractInstance | undefined
	latestLedger: number
}

const entryArgs = (entry: Entry): string[] =>
	"keyXdr" in entry
		? ["--id", entry.id, "--key-xdr", entry.keyXdr]
		: "id" in entry
			? ["--id", entry.id]
			: ["--wasm-hash", entry.wasmHash]

function fetchError(out: string): Error {
	return new Error(
		`stellar ledger entry fetch returned unexpected output:\n${out}`,
	)
}

/** The instance for a plain `{ id }` fetch, or `undefined` for the other entry kinds. */
function instanceOf(
	entry: Entry,
	decoded: xdr.LedgerEntryData,
	out: string,
): xdr.ScContractInstance | undefined {
	if ("wasmHash" in entry) {
		if (decoded.switch().name !== "contractCode") throw fetchError(out)
		return undefined
	}
	if (decoded.switch().name !== "contractData") throw fetchError(out)
	if ("keyXdr" in entry) return undefined
	const val = decoded.contractData().val()
	if (val.switch().name !== "scvContractInstance") throw fetchError(out)
	return val.instance()
}

export async function inspect(
	rpc: Rpc,
	entry: Entry,
	run: Runner = stellar,
): Promise<Inspection> {
	const args =
		"keyXdr" in entry
			? ["contract-data", "--contract", entry.id, "--key-xdr", entry.keyXdr]
			: "id" in entry
				? ["contract-data", "--contract", entry.id, "--instance"]
				: ["contract-code", "--wasm-hash", entry.wasmHash]
	const out = await run([
		"ledger",
		"entry",
		"fetch",
		...args,
		"--output",
		"xdr",
		...rpcArgs(rpc),
	])

	let parsed: unknown
	try {
		parsed = JSON.parse(out)
	} catch {
		throw fetchError(out)
	}
	if (typeof parsed !== "object" || parsed === null) throw fetchError(out)
	const { entries, latestLedger: latest } = parsed as Record<string, unknown>
	if (!Array.isArray(entries) || typeof latest !== "number")
		throw fetchError(out)
	if (entries.length === 0)
		return {
			archived: true,
			found: false,
			instance: undefined,
			latestLedger: latest,
		}
	if (entries.length > 1) throw fetchError(out)

	const [found] = entries as unknown[]
	if (typeof found !== "object" || found === null) throw fetchError(out)
	const { xdr: entryXdr, liveUntilLedgerSeq } = found as Record<string, unknown>
	if (typeof entryXdr !== "string" || typeof liveUntilLedgerSeq !== "number")
		throw fetchError(out)

	let decoded: xdr.LedgerEntryData
	try {
		decoded = xdr.LedgerEntryData.fromXDR(entryXdr, "base64")
	} catch {
		throw fetchError(out)
	}

	return {
		archived: liveUntilLedgerSeq < latest,
		found: true,
		instance: instanceOf(entry, decoded, out),
		latestLedger: latest,
	}
}

// The CLI pays with the account in STELLAR_ACCOUNT, inherited from the caller.
export async function restore(
	rpc: Rpc,
	entry: Entry,
	run: Runner = stellar,
): Promise<void> {
	await run(["contract", "restore", ...entryArgs(entry), ...rpcArgs(rpc)])
}

/** Returns the ledger the entry now lives until. */
export async function extend(
	rpc: Rpc,
	entry: Entry,
	ledgers: number,
	run: Runner = stellar,
): Promise<number> {
	const out = await run([
		"contract",
		"extend",
		...entryArgs(entry),
		"--ledgers-to-extend",
		String(ledgers),
		"--ttl-ledger-only",
		...rpcArgs(rpc),
	])
	const last = out.split("\n").at(-1) ?? ""
	if (!/^\d+$/.test(last.trim())) {
		throw new Error(
			`stellar contract extend printed no live-until ledger:\n${out}`,
		)
	}
	return Number(last)
}

export async function latestLedger(
	rpc: Rpc,
	run: Runner = stellar,
): Promise<number> {
	const out = await run([
		"ledger",
		"latest",
		"--output",
		"json",
		...rpcArgs(rpc),
	])
	const badOutput = () =>
		new Error(`stellar ledger latest returned no ledger sequence:\n${out}`)

	let parsed: unknown
	try {
		parsed = JSON.parse(out)
	} catch {
		throw badOutput()
	}
	const sequence =
		typeof parsed === "object" && parsed !== null
			? (parsed as { sequence?: unknown }).sequence
			: undefined
	if (
		typeof sequence !== "number" ||
		!Number.isInteger(sequence) ||
		sequence <= 0
	)
		throw badOutput()
	return sequence
}

/** The hex Wasm hash an instance runs, or `undefined` for a Stellar Asset Contract. */
export function wasmHashOf(
	instance: xdr.ScContractInstance,
): string | undefined {
	const executable = instance.executable()
	return executable.switch().name === "contractExecutableWasm"
		? executable.wasmHash().toString("hex")
		: undefined
}
