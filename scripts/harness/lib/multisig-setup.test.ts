import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Keypair } from "@stellar/stellar-sdk"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { SETUP_KEY_NAMES } from "./accounts.js"
import { deploymentFile, incompleteFile } from "./deployment.js"
import { ensureKeys } from "./keys.js"
import { deployStarted, setupKeysOf, type SetupDirs } from "./multisig-setup.js"

let root: string
let dirs: SetupDirs

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "multisig-setup-"))
	dirs = { package: root, repo: root }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const recordWith = (deployer: string, governance: string) =>
	JSON.stringify({
		accounts: {
			deployer: { public: deployer },
			governance: { public: governance },
		},
	})

describe("setup keys and the deploy record", () => {
	it("off mainnet finds no setup key and no deploy, even with a record", () => {
		for (const name of ["testnet", "local"] as const) {
			writeFileSync(
				deploymentFile(name, root),
				recordWith(Keypair.random().publicKey(), Keypair.random().publicKey()),
			)
			ensureKeys(name, root, SETUP_KEY_NAMES)
			expect(setupKeysOf(name, dirs)).toEqual([])
			expect(deployStarted(name, dirs)).toBe(false)
		}
	})

	it("counts an incomplete mainnet record as a deploy that started", () => {
		expect(deployStarted("mainnet", dirs)).toBe(false)
		writeFileSync(incompleteFile("mainnet", root), "{}")
		expect(deployStarted("mainnet", dirs)).toBe(true)
	})

	it("counts a complete mainnet record as a deploy that started", () => {
		writeFileSync(deploymentFile("mainnet", root), recordWith("G", "G"))
		expect(deployStarted("mainnet", dirs)).toBe(true)
	})

	it("reads the setup keys' public keys from the mainnet keys file", () => {
		const { accounts } = ensureKeys("mainnet", root, SETUP_KEY_NAMES)
		expect(setupKeysOf("mainnet", dirs)).toEqual([
			accounts.deployer.publicKey(),
			accounts.governance.publicKey(),
		])
	})

	it("merges both sources without duplicates", () => {
		const { accounts } = ensureKeys("mainnet", root, SETUP_KEY_NAMES)
		const other = Keypair.random().publicKey()
		writeFileSync(
			deploymentFile("mainnet", root),
			recordWith(accounts.deployer.publicKey(), other),
		)
		expect(setupKeysOf("mainnet", dirs)).toEqual([
			accounts.deployer.publicKey(),
			other,
			accounts.governance.publicKey(),
		])
	})
})
