import { xdr } from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import {
	CONTRACT_A,
	CONTRACT_B,
	CONTRACT_C,
	FakeLedger,
	RPC,
	WASM_HASH,
	codeData,
	entryKey,
	fetchOutput,
	instanceData,
	pendingData,
} from "./fake-ledger.js"
import { keepAlive, keepDeploymentAlive, type Log } from "./keep-alive.js"
import { identityWasmKey } from "./registry-keys.js"
import { openChangesKey, pendingChangeKey } from "./timelock-keys.js"
import { type Runner, wasmHashOf } from "./ttl.js"

const steps = (ledger: FakeLedger) =>
	ledger.calls.map((args) => args.slice(0, 2).join(" "))

const open = (...ids: number[]): xdr.ScMapEntry =>
	new xdr.ScMapEntry({
		key: openChangesKey(),
		val: xdr.ScVal.scvVec(ids.map((id) => xdr.ScVal.scvU32(id))),
	})

describe("keepAlive", () => {
	it("extends a live entry without restoring it", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []
		ledger.put(
			entryKey({ id: CONTRACT_A }),
			instanceData(CONTRACT_A, { wasmHash: WASM_HASH }),
			2000,
		)

		await keepAlive(
			RPC,
			{ id: CONTRACT_A },
			"vault instance",
			ledger.run,
			(l) => lines.push(l),
		)

		expect(steps(ledger)).toEqual(["ledger entry", "contract extend"])
		expect(lines).toEqual(["vault instance live until ledger 519400"])
	})

	it.each(["absent", "expired"] as const)(
		"restores an archived entry the RPC answers as %s, then extends it",
		async (whenArchived) => {
			const ledger = new FakeLedger()
			const lines: string[] = []
			ledger.put(
				entryKey({ id: CONTRACT_A }),
				instanceData(CONTRACT_A, { wasmHash: WASM_HASH }),
				900,
				whenArchived,
			)

			const instance = await keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				ledger.run,
				(l) => lines.push(l),
			)

			expect(steps(ledger)).toEqual([
				"ledger entry",
				"contract restore",
				"ledger entry",
				"contract extend",
			])
			expect(lines).toEqual([
				"vault instance restored",
				"vault instance live until ledger 519400",
			])
			expect(wasmHashOf(instance!)).toBe(WASM_HASH)
		},
	)

	it("stops when the RPC has no entry, live or archived", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []

		let error: unknown
		try {
			await keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				ledger.run,
				(l) => lines.push(l),
			)
		} catch (caught) {
			error = caught
		}

		expect(error).toBeInstanceOf(Error)
		expect((error as Error).message).toMatch(
			/no entry for it, live or archived/,
		)
		expect((error as Error).message).toContain(RPC.rpcUrl)
	})

	it("stops when an entry is still archived after its restore", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []
		ledger.put(
			entryKey({ id: CONTRACT_A }),
			instanceData(CONTRACT_A, { wasmHash: WASM_HASH }),
			900,
		)
		ledger.restoreDoesNothing = true

		await expect(
			keepAlive(RPC, { id: CONTRACT_A }, "vault instance", ledger.run, (l) =>
				lines.push(l),
			),
		).rejects.toThrow(/still archived after the restore/)
	})

	/** A runner whose `contract extend` answer is fixed, independent of the fetch. */
	function scriptedExtend(latest: number, extendsTo: string): Runner {
		return (args) => {
			if (args[0] === "contract" && args[1] === "extend")
				return Promise.resolve(extendsTo)
			return Promise.resolve(
				fetchOutput(latest, [
					{
						xdr: instanceData(CONTRACT_A, { wasmHash: WASM_HASH }),
						liveUntilLedgerSeq: latest + 1000,
					},
				]),
			)
		}
	}

	it("refuses a live-until behind the latest ledger plus the extend length", async () => {
		await expect(
			keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				scriptedExtend(300, "299"),
			),
		).rejects.toThrow(/vault instance.*299.*300/s)
	})

	it("refuses a live-until ledger of 0 from a lagging extend", async () => {
		await expect(
			keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				scriptedExtend(300, "0"),
			),
		).rejects.toThrow(/vault instance.*0.*300/s)
	})

	it("accepts a normal extend to latest plus the extend length", async () => {
		await expect(
			keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				scriptedExtend(300, String(300 + 518_400)),
			),
		).resolves.toBeDefined()
	})

	it("accepts an entry already living longer than the target", async () => {
		await expect(
			keepAlive(
				RPC,
				{ id: CONTRACT_A },
				"vault instance",
				scriptedExtend(300, String(300 + 518_400 + 1_000_000)),
			),
		).resolves.toBeDefined()
	})
})

describe("keepDeploymentAlive", () => {
	it("extends every entry by the length it is given", async () => {
		const ledger = new FakeLedger()
		ledger.put(entryKey({ id: CONTRACT_C }), instanceData(CONTRACT_C, {}), 2000)

		await keepDeploymentAlive(
			RPC,
			[["asset", CONTRACT_C]],
			ledger.run,
			() => undefined,
			120 * 17_280,
		)

		const extended = ledger.calls.find((args) => args[1] === "extend")
		expect(extended).toContain(String(120 * 17_280))
	})

	it("keeps alive each instance, the Wasm it runs once per hash, and each open change", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []
		const log: Log = (l) => lines.push(l)

		ledger.put(
			entryKey({ id: CONTRACT_A }),
			instanceData(CONTRACT_A, { wasmHash: WASM_HASH, storage: [open(1, 2)] }),
			2000,
		)
		ledger.put(
			entryKey({ id: CONTRACT_B }),
			instanceData(CONTRACT_B, { wasmHash: WASM_HASH }),
			2000,
		)
		ledger.put(entryKey({ id: CONTRACT_C }), instanceData(CONTRACT_C, {}), 2000)
		ledger.put(entryKey({ wasmHash: WASM_HASH }), codeData(WASM_HASH), 2000)
		ledger.put(
			entryKey({
				id: CONTRACT_A,
				keyXdr: pendingChangeKey(1).toXDR("base64"),
			}),
			pendingData(CONTRACT_A, pendingChangeKey(1).toXDR("base64")),
			2000,
		)
		ledger.put(
			entryKey({
				id: CONTRACT_A,
				keyXdr: pendingChangeKey(2).toXDR("base64"),
			}),
			pendingData(CONTRACT_A, pendingChangeKey(2).toXDR("base64")),
			900,
			"absent",
		)

		await keepDeploymentAlive(
			RPC,
			[
				["vault", CONTRACT_A],
				["oracle", CONTRACT_B],
				["asset", CONTRACT_C],
			],
			ledger.run,
			log,
		)

		expect(lines).toEqual([
			"vault instance live until ledger 519400",
			"oracle instance live until ledger 519400",
			"asset instance live until ledger 519400",
			`code ${WASM_HASH.slice(0, 8)} live until ledger 519400`,
			"vault pending change 1 live until ledger 519400",
			"vault pending change 2 restored",
			"vault pending change 2 live until ledger 519400",
		])
		const restored = ledger.calls.find((a) => a[1] === "restore")
		expect(restored).toContain(pendingChangeKey(2).toXDR("base64"))
		expect(
			ledger.calls
				.filter((a) => a.includes("--key-xdr"))
				.every((a) => a.includes(CONTRACT_A)),
		).toBe(true)
	})

	it("keeps alive the code the registry deploys identities from", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []
		const log: Log = (l) => lines.push(l)
		const identityHash = Buffer.alloc(32, 0x22).toString("hex")
		const identityCode = new xdr.ScMapEntry({
			key: identityWasmKey(),
			val: xdr.ScVal.scvBytes(Buffer.from(identityHash, "hex")),
		})

		ledger.put(
			entryKey({ id: CONTRACT_A }),
			instanceData(CONTRACT_A, {
				wasmHash: WASM_HASH,
				storage: [identityCode],
			}),
			2000,
		)
		ledger.put(entryKey({ wasmHash: WASM_HASH }), codeData(WASM_HASH), 2000)
		ledger.put(
			entryKey({ wasmHash: identityHash }),
			codeData(identityHash),
			900,
		)

		await keepDeploymentAlive(
			RPC,
			[["identity_registry", CONTRACT_A]],
			ledger.run,
			log,
		)

		expect(lines).toEqual([
			"identity_registry instance live until ledger 519400",
			`code ${WASM_HASH.slice(0, 8)} live until ledger 519400`,
			`identity code ${identityHash.slice(0, 8)} restored`,
			`identity code ${identityHash.slice(0, 8)} live until ledger 519400`,
		])
	})

	it("reads open changes from an instance restored from archive", async () => {
		const ledger = new FakeLedger()
		const lines: string[] = []
		const log: Log = (l) => lines.push(l)

		ledger.put(
			entryKey({ id: CONTRACT_A }),
			instanceData(CONTRACT_A, { wasmHash: WASM_HASH, storage: [open(3)] }),
			900,
			"absent",
		)
		ledger.put(entryKey({ wasmHash: WASM_HASH }), codeData(WASM_HASH), 2000)
		ledger.put(
			entryKey({
				id: CONTRACT_A,
				keyXdr: pendingChangeKey(3).toXDR("base64"),
			}),
			pendingData(CONTRACT_A, pendingChangeKey(3).toXDR("base64")),
			2000,
		)

		await keepDeploymentAlive(RPC, [["vault", CONTRACT_A]], ledger.run, log)

		expect(lines).toContain("vault instance restored")
		expect(lines).toContain("vault pending change 3 live until ledger 519400")
	})
})
