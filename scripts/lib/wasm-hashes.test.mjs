import { createHash } from "node:crypto"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"
import {
	CONTAINER_STAMP,
	compareHashes,
	containerBuildStatus,
	expectedHashes,
	formatHashes,
	installBuild,
	wasmHashes,
} from "./wasm-hashes.mjs"

const sha = (content) => createHash("sha256").update(content).digest("hex")

const scratch = () => mkdtempSync(join(tmpdir(), "wasm-hashes-"))

const wasmDir = (files) => {
	const dir = scratch()
	for (const [name, content] of Object.entries(files)) {
		writeFileSync(join(dir, name), content)
	}
	return dir
}

const fileWith = (name, text) => {
	const file = join(scratch(), name)
	writeFileSync(file, text)
	return file
}

// A sha256sum list naming each file with the hash of the given content.
const listOf = (files) =>
	fileWith(
		"reference.sha256",
		formatHashes(
			Object.fromEntries(
				Object.entries(files).map(([name, content]) => [name, sha(content)]),
			),
		),
	)

describe("wasmHashes", () => {
	it("hashes every Wasm file in a directory, and nothing else", () => {
		const dir = wasmDir({
			"b.wasm": "bee",
			"a.wasm": "ay",
			[CONTAINER_STAMP]: "not a wasm",
		})

		expect(wasmHashes(dir)).toEqual({
			"a.wasm": sha("ay"),
			"b.wasm": sha("bee"),
		})
	})

	it("prints them as sha256sum does, sorted by name", () => {
		expect(
			formatHashes({ "b.wasm": "2".repeat(64), "a.wasm": "1".repeat(64) }),
		).toBe(`${"1".repeat(64)}  a.wasm\n${"2".repeat(64)}  b.wasm\n`)
	})
})

describe("expectedHashes", () => {
	it("reads every contract and uploaded code of a deployment manifest", () => {
		const manifest = fileWith(
			"staging.json",
			JSON.stringify({
				environment: "staging",
				contracts: {
					async_vault: { id: "CA", wasmSha256: "a".repeat(64), wasmBytes: 1 },
					share_token: { id: "CB", wasmSha256: "b".repeat(64), wasmBytes: 2 },
				},
				code: {
					investor_identity: { wasmSha256: "c".repeat(64), wasmBytes: 3 },
				},
				asset: { id: "CC" },
			}),
		)

		expect(expectedHashes(manifest)).toEqual({
			"async_vault.wasm": "a".repeat(64),
			"share_token.wasm": "b".repeat(64),
			"investor_identity.wasm": "c".repeat(64),
		})
	})

	it("reads the hashes of a harness deployment record", () => {
		const record = fileWith(
			"deployed.testnet.json",
			JSON.stringify({
				commit: "abc",
				wasmHashes: { async_vault: "a".repeat(64), sep40_feed: "b".repeat(64) },
			}),
		)

		expect(expectedHashes(record)).toEqual({
			"async_vault.wasm": "a".repeat(64),
			"sep40_feed.wasm": "b".repeat(64),
		})
	})

	it("reads a sha256sum list, with paths or a CI log's timestamps", () => {
		const list = fileWith(
			"ci.txt",
			[
				`${"a".repeat(64)}  async_vault.wasm`,
				`${"b".repeat(64)} *target/wasm32v1-none/release/share_token.wasm`,
				`2026-12-02T16:04:58.1234567Z ${"c".repeat(64)}  nav_oracle.wasm`,
				"##[group]Run something else",
				`${"a".repeat(64)}  async_vault.wasm`,
				"",
			].join("\n"),
		)

		expect(expectedHashes(list)).toEqual({
			"async_vault.wasm": "a".repeat(64),
			"share_token.wasm": "b".repeat(64),
			"nav_oracle.wasm": "c".repeat(64),
		})
	})

	it("refuses a list that gives one file two hashes", () => {
		const list = fileWith(
			"ci.txt",
			`${"a".repeat(64)}  async_vault.wasm\n${"b".repeat(64)}  async_vault.wasm\n`,
		)

		expect(() => expectedHashes(list)).toThrow(/async_vault\.wasm/)
	})

	it("refuses a file that names no hash", () => {
		const empty = fileWith("empty.txt", "nothing here\n")

		expect(() => expectedHashes(empty)).toThrow(/no Wasm hash/)
	})

	it("refuses a manifest entry whose hash is not a SHA-256", () => {
		const manifest = fileWith(
			"bad.json",
			JSON.stringify({ contracts: { async_vault: { wasmSha256: "abc" } } }),
		)

		expect(() => expectedHashes(manifest)).toThrow(/async_vault/)
	})
})

describe("compareHashes", () => {
	it("sorts each expected file into equal, different or missing", () => {
		const result = compareHashes(
			{ "a.wasm": "1", "b.wasm": "2", "extra.wasm": "4" },
			{ "a.wasm": "1", "b.wasm": "9", "c.wasm": "3" },
		)

		expect(result).toEqual({
			equal: ["a.wasm"],
			different: ["b.wasm"],
			missing: ["c.wasm"],
			unchecked: ["extra.wasm"],
		})
	})
})

describe("installBuild", () => {
	it("copies a build equal to its reference and records the comparison", () => {
		const files = { "a.wasm": "container a", "b.wasm": "container b" }
		const reference = listOf(files)
		const release = join(scratch(), "release")

		expect(
			installBuild(wasmDir(files), release, { commit: "c0ffee", reference }),
		).toEqual(["a.wasm", "b.wasm"])
		expect(readFileSync(join(release, "a.wasm"), "utf8")).toBe("container a")
		expect(
			JSON.parse(readFileSync(join(release, CONTAINER_STAMP), "utf8")),
		).toEqual({
			commit: "c0ffee",
			comparedWith: reference,
			comparedWithSha256: sha(readFileSync(reference)),
			files: { "a.wasm": sha("container a"), "b.wasm": sha("container b") },
		})
	})

	it("records the reference under the name it is given", () => {
		const files = { "a.wasm": "a" }
		const reference = listOf(files)
		const release = join(scratch(), "release")

		installBuild(wasmDir(files), release, {
			commit: "c0ffee",
			reference,
			referenceName: "ci-hashes.log",
		})

		expect(
			JSON.parse(readFileSync(join(release, CONTAINER_STAMP), "utf8")),
		).toMatchObject({
			comparedWith: "ci-hashes.log",
			comparedWithSha256: sha(readFileSync(reference)),
		})
	})

	it("copies only the files its reference names", () => {
		const release = join(scratch(), "release")

		const installed = installBuild(
			wasmDir({ "a.wasm": "a", "extra.wasm": "extra" }),
			release,
			{ commit: "c0ffee", reference: listOf({ "a.wasm": "a" }) },
		)

		expect(installed).toEqual(["a.wasm"])
		expect(existsSync(join(release, "extra.wasm"))).toBe(false)
	})

	it("refuses to install a build compared with nothing", () => {
		const release = join(scratch(), "release")

		expect(() =>
			installBuild(wasmDir({ "a.wasm": "a" }), release, { commit: "c0ffee" }),
		).toThrow(/--compare/)
		expect(existsSync(release)).toBe(false)
	})

	it("refuses a build that differs from its reference and leaves the release directory alone", () => {
		const release = wasmDir({ "a.wasm": "local a" })

		expect(() =>
			installBuild(wasmDir({ "a.wasm": "container a" }), release, {
				commit: "c0ffee",
				reference: listOf({ "a.wasm": "other a" }),
			}),
		).toThrow(/a\.wasm/)
		expect(readFileSync(join(release, "a.wasm"), "utf8")).toBe("local a")
		expect(existsSync(join(release, CONTAINER_STAMP))).toBe(false)
	})

	it("refuses a build that lacks a file its reference names", () => {
		const release = join(scratch(), "release")

		expect(() =>
			installBuild(wasmDir({ "a.wasm": "a" }), release, {
				commit: "c0ffee",
				reference: listOf({ "a.wasm": "a", "b.wasm": "b" }),
			}),
		).toThrow(/b\.wasm/)
	})

	it("replaces the files of an earlier build", () => {
		const release = wasmDir({ "a.wasm": "local a" })

		installBuild(wasmDir({ "a.wasm": "container a" }), release, {
			commit: "c0ffee",
			reference: listOf({ "a.wasm": "container a" }),
		})

		expect(readFileSync(join(release, "a.wasm"), "utf8")).toBe("container a")
	})
})

describe("containerBuildStatus", () => {
	const files = { "async_vault.wasm": "v", "share_token.wasm": "s" }

	const installed = (built = files) => {
		const release = join(scratch(), "release")
		const reference = listOf(built)
		installBuild(wasmDir(built), release, { commit: "c0ffee", reference })
		return { release, reference }
	}

	const deployed = (release) => ({
		async_vault: join(release, "async_vault.wasm"),
		share_token: join(release, "share_token.wasm"),
	})

	it("is none without a container build", () => {
		const release = wasmDir(files)

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "none",
		})
	})

	it("names the reference the installed build was compared with", () => {
		const { release, reference } = installed()

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "compared",
			commit: "c0ffee",
			reference,
			referenceSha256: sha(readFileSync(reference)),
		})
	})

	it("names a file rebuilt on this machine after the container build", () => {
		const { release } = installed()
		writeFileSync(join(release, "share_token.wasm"), "local s")

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "differs",
			names: ["share_token"],
		})
	})

	it("names a file the container build did not install", () => {
		const { release } = installed({ "async_vault.wasm": "v" })
		writeFileSync(join(release, "share_token.wasm"), "local s")

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "differs",
			names: ["share_token"],
		})
	})

	it("names a file an interrupted copy left as this machine's build", () => {
		const release = join(scratch(), "release")
		mkdirSync(release)
		writeFileSync(join(release, "async_vault.wasm"), "local v")
		writeFileSync(
			join(release, CONTAINER_STAMP),
			JSON.stringify({
				commit: "c0ffee",
				comparedWith: "ci.sha256",
				comparedWithSha256: "f".repeat(64),
				files: { "async_vault.wasm": sha("v") },
			}),
		)

		expect(
			containerBuildStatus(
				release,
				{ async_vault: join(release, "async_vault.wasm") },
				"c0ffee",
			),
		).toEqual({ kind: "differs", names: ["async_vault"] })
	})

	it("flags a container build of another commit", () => {
		const { release } = installed()

		expect(containerBuildStatus(release, deployed(release), "beef")).toEqual({
			kind: "other-commit",
			built: "c0ffee",
			checkedOut: "beef",
		})
	})

	it("flags a record that names no comparison", () => {
		const release = wasmDir(files)
		writeFileSync(
			join(release, CONTAINER_STAMP),
			JSON.stringify({
				commit: "c0ffee",
				files: { "async_vault.wasm": sha("v"), "share_token.wasm": sha("s") },
			}),
		)

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "uncompared",
		})
	})

	it("flags a record it cannot read", () => {
		const release = wasmDir(files)
		writeFileSync(join(release, CONTAINER_STAMP), "not json")

		expect(containerBuildStatus(release, deployed(release), "c0ffee")).toEqual({
			kind: "uncompared",
		})
	})
})
