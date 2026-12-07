import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Keypair, Networks } from "@stellar/stellar-sdk"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ACCOUNT_NAMES, type Accounts } from "./accounts.js"
import {
	clearIncomplete,
	deploymentFile,
	incompleteFile,
	publicKeysOf,
	refuseIncomplete,
	refuseUnreproducibleSource,
	renderAddressesTable,
	replaceContracts,
	saveDeployment,
	withFeed,
	writeIncomplete,
	writeManifest,
	type Deployment,
	type IncompleteDeployment,
} from "./deployment.js"

let dir = ""

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "harness-records-"))
})

afterEach(() => {
	rmSync(dir, { recursive: true, force: true })
})

const record = (deployedAt: string): Deployment => ({
	network: "local",
	deployedAt,
	commit: "0123456789abcdef0123456789abcdef01234567",
	uncommittedChanges: false,
	feedCommit: "0123456789abcdef0123456789abcdef01234567",
	feedUncommittedChanges: false,
	startLedger: 1,
	ledger: 1,
	asset: { code: "USDC", issuer: "G", contract: "C" },
	contracts: {
		compliance: "C1",
		identity_verifier: "C2",
		share_token: "C3",
		nav_oracle: "C4",
		async_vault: "C5",
		sep40_feed: "C6",
		claim_topics: "C7",
		identity_registry: "C8",
		claim_issuer: "C9",
	},
	wasmHashes: {
		compliance: "H1",
		identity_verifier: "H2",
		share_token: "H3",
		nav_oracle: "H4",
		async_vault: "H5",
		sep40_feed: "H6",
		claim_topics: "H7",
		identity_registry: "H8",
		claim_issuer: "H9",
		investor_identity: "H10",
	},
	wasmBytes: {
		compliance: 1,
		identity_verifier: 2,
		share_token: 3,
		nav_oracle: 4,
		async_vault: 5,
		sep40_feed: 6,
		claim_topics: 7,
		identity_registry: 8,
		claim_issuer: 9,
		investor_identity: 10,
	},
	accounts: {} as Deployment["accounts"],
})

const beforeFeed = (deployedAt: string): Deployment => {
	const full = record(deployedAt)
	const { sep40_feed: _feed, ...contracts } = full.contracts
	const { sep40_feed: _hash, ...wasmHashes } = full.wasmHashes
	const { sep40_feed: _bytes, ...wasmBytes } = full.wasmBytes
	return {
		...full,
		contracts: contracts as Deployment["contracts"],
		wasmHashes: wasmHashes as Deployment["wasmHashes"],
		wasmBytes: wasmBytes as Deployment["wasmBytes"],
	}
}

const deployedAtOf = (file: string): unknown =>
	(JSON.parse(readFileSync(file, "utf8")) as { deployedAt?: unknown })
		.deployedAt

describe("saveDeployment", () => {
	it("keeps nothing aside on the first deploy", () => {
		expect(
			saveDeployment(record("2026-10-01T12:30:45.678Z"), dir),
		).toBeUndefined()
		expect(readdirSync(dir)).toEqual(["deployed.local.json"])
	})

	it("keeps the previous record under the time it was deployed", () => {
		saveDeployment(record("2026-10-01T12:30:45.678Z"), dir)

		const kept = saveDeployment(record("2026-10-22T09:00:00.000Z"), dir)

		expect(kept).toBe(join(dir, "deployed.local.2026-10-01T12-30-45-678Z.json"))
		expect(deployedAtOf(kept ?? "")).toBe("2026-10-01T12:30:45.678Z")
		expect(deployedAtOf(deploymentFile("local", dir))).toBe(
			"2026-10-22T09:00:00.000Z",
		)
	})

	it("never overwrites a record it kept before", () => {
		const twice = "2026-10-01T12:30:45.678Z"
		saveDeployment(record(twice), dir)
		saveDeployment(record(twice), dir)

		const kept = saveDeployment(record("2026-10-22T09:00:00.000Z"), dir)

		expect(kept).toBe(
			join(dir, "deployed.local.2026-10-01T12-30-45-678Z-1.json"),
		)
		expect(readdirSync(dir).sort()).toEqual([
			"deployed.local.2026-10-01T12-30-45-678Z-1.json",
			"deployed.local.2026-10-01T12-30-45-678Z.json",
			"deployed.local.json",
		])
	})

	it.each(["{}\n", "not json\n"])(
		"names a record without a readable time after the file's time: %j",
		(content) => {
			const file = deploymentFile("local", dir)
			writeFileSync(file, content)
			const modified = new Date("2026-03-04T05:06:07.000Z")
			utimesSync(file, modified, modified)

			const kept = saveDeployment(record("2026-10-22T09:00:00.000Z"), dir)

			expect(kept).toBe(
				join(dir, "deployed.local.2026-03-04T05-06-07-000Z.json"),
			)
			expect(readFileSync(kept ?? "", "utf8")).toBe(content)
		},
	)
})

describe("writeManifest", () => {
	const testnet = (): Deployment => ({
		...record("2026-11-30T12:00:00.000Z"),
		network: "testnet",
		startLedger: 100,
		ledger: 140,
	})

	const manifestIn = (root: string): unknown =>
		JSON.parse(readFileSync(join(root, "deployments", "staging.json"), "utf8"))

	it("a deploy writes the manifest with every contract's id and hash", () => {
		writeManifest(testnet(), dir)

		expect(manifestIn(dir)).toEqual({
			environment: "staging",
			networkPassphrase: "Test SDF Network ; September 2015",
			commit: "0123456789abcdef0123456789abcdef01234567",
			startLedger: 100,
			contracts: {
				compliance: { id: "C1", wasmSha256: "H1", wasmBytes: 1 },
				claim_topics: { id: "C7", wasmSha256: "H7", wasmBytes: 7 },
				identity_registry: { id: "C8", wasmSha256: "H8", wasmBytes: 8 },
				identity_verifier: { id: "C2", wasmSha256: "H2", wasmBytes: 2 },
				claim_issuer: { id: "C9", wasmSha256: "H9", wasmBytes: 9 },
				share_token: { id: "C3", wasmSha256: "H3", wasmBytes: 3 },
				nav_oracle: { id: "C4", wasmSha256: "H4", wasmBytes: 4 },
				async_vault: { id: "C5", wasmSha256: "H5", wasmBytes: 5 },
				sep40_feed: { id: "C6", wasmSha256: "H6", wasmBytes: 6 },
			},
			code: { investor_identity: { wasmSha256: "H10", wasmBytes: 10 } },
			asset: { id: "C" },
		})
	})

	it("the manifest says how the Wasm was built and what a container build was compared with", () => {
		const wasmBuild = {
			kind: "container",
			comparedWith: "ci-hashes.log",
			comparedWithSha256: "ab".repeat(32),
		} as const

		writeManifest({ ...testnet(), wasmBuild }, dir)

		expect(manifestIn(dir)).toMatchObject({ wasmBuild })
	})

	it("the manifest records the ledger the deploy started at", () => {
		writeManifest(testnet(), dir)

		expect(manifestIn(dir)).toMatchObject({ startLedger: 100 })
	})

	it("writes none for a local deploy, whose ids environments.toml does not keep", () => {
		writeManifest(record("2026-11-30T12:00:00.000Z"), dir)

		expect(readdirSync(dir)).toEqual([])
	})

	it("refuses a record deployed with uncommitted changes", () => {
		const dirty = { ...testnet(), uncommittedChanges: true }

		expect(() => writeManifest(dirty, dir)).toThrow(/uncommitted changes/)
		expect(readdirSync(dir)).toEqual([])
	})

	it("refuses a record whose feed was built at another commit", () => {
		const mixed = {
			...testnet(),
			feedCommit: "fedcba9876543210fedcba9876543210fedcba9",
		}

		expect(() => writeManifest(mixed, dir)).toThrow(
			/sep40_feed was built at fedcba98.* names one commit/,
		)
		expect(readdirSync(dir)).toEqual([])
	})

	it("refuses an older record without the start ledger or a Wasm size", () => {
		const { startLedger: _start, ...older } = testnet()
		const { sep40_feed: _bytes, ...wasmBytes } = older.wasmBytes

		expect(() =>
			writeManifest({ ...older, wasmBytes } as unknown as Deployment, dir),
		).toThrow("the deploy record has no startLedger, wasmBytes.sep40_feed")
		expect(readdirSync(dir)).toEqual([])
	})
})

describe("a mainnet deploy", () => {
	const mainnet = (): Deployment => ({
		...record("2026-12-01T12:00:00.000Z"),
		network: "mainnet",
		startLedger: 100,
		ledger: 140,
	})

	it("writes [production.contracts] and deployments/production.json", () => {
		const root = join(dir, "repo")
		mkdirSync(root)
		const staging = '[staging.contracts]\nasync_vault = { id = "STAGING" }\n'
		writeFileSync(
			join(root, "environments.toml"),
			`${staging}\n[production.network]\nnetwork-passphrase = "${Networks.PUBLIC}"\n\n[production.contracts]\n`,
		)

		saveDeployment(mainnet(), dir, root)

		const toml = readFileSync(join(root, "environments.toml"), "utf8")
		expect(toml).toContain(staging)
		expect(toml).toContain(
			'[production.contracts]\nasync_vault = { id = "C5" }\n',
		)
		expect(toml).toContain('sep40_feed = { id = "C6" }\nasset = { id = "C" }')
		expect(
			JSON.parse(
				readFileSync(join(root, "deployments", "production.json"), "utf8"),
			),
		).toMatchObject({
			environment: "production",
			networkPassphrase: Networks.PUBLIC,
			commit: "0123456789abcdef0123456789abcdef01234567",
			startLedger: 100,
			asset: { id: "C" },
		})
		expect(readdirSync(root).sort()).toEqual([
			"deployments",
			"environments.toml",
		])
		expect(readdirSync(dir)).toContain("deployed.mainnet.json")
	})

	it("records the issuer's flags in the manifest when the deploy read them", () => {
		const root = join(dir, "repo")
		mkdirSync(root)
		const issuerFlags = {
			authRequired: false,
			authRevocable: true,
			authClawbackEnabled: true,
			authImmutable: false,
		}
		const read = mainnet()

		writeManifest({ ...read, asset: { ...read.asset, issuerFlags } }, root)

		expect(
			JSON.parse(
				readFileSync(join(root, "deployments", "production.json"), "utf8"),
			),
		).toMatchObject({ asset: { id: "C", issuerFlags } })
	})
})

describe("refuseUnreproducibleSource", () => {
	const clean = {
		commit: "0123456789abcdef0123456789abcdef01234567",
		uncommittedChanges: false,
	}

	it("refuses a testnet deploy from a checkout with uncommitted changes", () => {
		expect(() =>
			refuseUnreproducibleSource(
				"testnet",
				{ ...clean, uncommittedChanges: true },
				clean.commit,
			),
		).toThrow(/uncommitted changes, so its commit cannot rebuild/)
	})

	const refusalFor = (changedPaths: string[]): string => {
		try {
			refuseUnreproducibleSource(
				"testnet",
				{ ...clean, uncommittedChanges: true, changedPaths },
				clean.commit,
			)
		} catch (error) {
			return (error as Error).message
		}
		throw new Error("not refused")
	}

	it("names the changed files, the first three and how many more", () => {
		expect(refusalFor(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"])).toContain(
			"uncommitted changes (a.ts, b.ts, c.ts and 2 more)",
		)
	})

	it("says to restore a lockfile the development tooling rewrote, not to commit it", () => {
		expect(refusalFor(["package-lock.json"])).toMatch(
			/\(package-lock\.json\).*rewrites package-lock\.json.*`git restore package-lock\.json` rather than committing it/,
		)
	})

	it("says nothing about the lockfile when it is not among the changes", () => {
		const message = refusalFor(["app/a.ts"])

		expect(message).toContain("(app/a.ts)")
		expect(message).not.toContain("package-lock")
	})

	it("lets a local deploy run from one", () => {
		expect(() =>
			refuseUnreproducibleSource(
				"local",
				{ ...clean, uncommittedChanges: true },
				clean.commit,
			),
		).not.toThrow()
	})

	it("refuses a feed for a set whose record has no commit", () => {
		expect(() =>
			refuseUnreproducibleSource("testnet", clean, undefined),
		).toThrow(/predates recorded commits.*Redeploy the whole set/)
	})

	it("refuses a feed built at another commit than its set's", () => {
		expect(() =>
			refuseUnreproducibleSource(
				"testnet",
				clean,
				"fedcba9876543210fedcba9876543210fedcba9",
			),
		).toThrow(/deployed from fedcba98.*checkout is at 01234567/)
	})

	it("lets a clean testnet deploy run", () => {
		expect(() =>
			refuseUnreproducibleSource("testnet", clean, clean.commit),
		).not.toThrow()
	})
})

const progress = (): IncompleteDeployment => ({
	network: "local",
	startedAt: "2026-10-28T12:00:00.000Z",
	complete: false,
	asset: { code: "USDC", issuer: "G", contract: "C" },
	contracts: { compliance: "C1", identity_verifier: "C2" },
})

describe("writeIncomplete", () => {
	it("keeps the contracts of an unfinished deploy in their own file", () => {
		writeIncomplete(progress(), dir)

		expect(
			JSON.parse(readFileSync(incompleteFile("local", dir), "utf8")),
		).toEqual(progress())
		expect(readdirSync(dir)).toEqual(["deployed.local.incomplete.json"])
	})
})

describe("refuseIncomplete", () => {
	it("refuses a deploy while an unfinished deploy's file is there", () => {
		writeIncomplete(progress(), dir)

		expect(() => refuseIncomplete("local", dir)).toThrow(
			/deployed\.local\.incomplete\.json/,
		)
		expect(() => refuseIncomplete("local", dir)).toThrow(
			"Move or delete that file",
		)
	})

	it("lets a deploy run once the file is gone", () => {
		writeIncomplete(progress(), dir)

		clearIncomplete("local", dir)

		expect(() => refuseIncomplete("local", dir)).not.toThrow()
		expect(() => clearIncomplete("local", dir)).not.toThrow()
	})
})

describe("publicKeysOf", () => {
	it("records each account's public key and no secret key", () => {
		const accounts = Object.fromEntries(
			ACCOUNT_NAMES.map((name) => [name, Keypair.random()]),
		) as Accounts
		saveDeployment(
			{
				...record("2026-10-01T12:30:45.678Z"),
				accounts: publicKeysOf(accounts),
			},
			dir,
		)
		const text = readFileSync(deploymentFile("local", dir), "utf8")
		for (const name of ACCOUNT_NAMES) {
			expect(text).toContain(accounts[name].publicKey())
			expect(text).not.toContain(accounts[name].secret())
		}
	})
})

const at = "2026-11-04T00:00:00.000Z"

describe("withFeed", () => {
	it("adds the feed, its Wasm hash and size and its own source commit to a set deployed before the feed", () => {
		const added = withFeed(
			beforeFeed(at),
			"C70",
			{ hash: "H70", bytes: 70 },
			{
				commit: "fedcba9876543210fedcba9876543210fedcba9",
				uncommittedChanges: true,
			},
		)
		expect(added.contracts.sep40_feed).toBe("C70")
		expect(added.wasmHashes.sep40_feed).toBe("H70")
		expect(added.wasmBytes.sep40_feed).toBe(70)
		expect(added.contracts.async_vault).toBe("C5")
		expect(added.feedCommit).toBe("fedcba9876543210fedcba9876543210fedcba9")
		expect(added.feedUncommittedChanges).toBe(true)
		expect(added.commit).toBe("0123456789abcdef0123456789abcdef01234567")
	})

	it("refuses a set that already has a feed", () => {
		expect(() =>
			withFeed(
				record(at),
				"C70",
				{ hash: "H70", bytes: 70 },
				{
					commit: "fedcba9876543210fedcba9876543210fedcba9",
					uncommittedChanges: false,
				},
			),
		).toThrow(/already has a sep40_feed/)
	})
})

describe("replaceContracts", () => {
	it("rewrites a staging block that already lists the feed", () => {
		const before =
			'[staging.contracts]\nasync_vault = { id = "OLD" }\nsep40_feed = { id = "OLDFEED" }\n\n### Production'
		const after = replaceContracts(before, "staging", record(at))
		expect(after.match(/^sep40_feed = /gm)).toHaveLength(1)
		expect(after).toContain('sep40_feed = { id = "C6" }')
		expect(after).toContain("### Production")
	})

	it("lists the identity contracts", () => {
		const after = replaceContracts(
			'[staging.contracts]\nasync_vault = { id = "OLD" }\n',
			"staging",
			record(at),
		)
		expect(after).toContain('identity_registry = { id = "C8" }')
		expect(after).toContain('claim_topics = { id = "C7" }')
		expect(after).toContain('claim_issuer = { id = "C9" }')
	})
})

describe("renderAddressesTable", () => {
	it("lists the feed", () => {
		expect(renderAddressesTable(record(at))).toContain(
			"| `sep40_feed` | `C6` |",
		)
	})

	it("lists the identity contracts", () => {
		const table = renderAddressesTable(record(at))
		expect(table).toContain("| `identity_registry` | `C8` |")
		expect(table).toContain("| `claim_topics` | `C7` |")
		expect(table).toContain("| `claim_issuer` | `C9` |")
	})
})
