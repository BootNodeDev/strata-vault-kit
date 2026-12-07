import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { WASM_NAMES, type WasmName } from "./deployment.js"
import {
	containerBuildReport,
	readProvenance,
	sourceCommit,
	wasmHash,
} from "./provenance.js"

let dir = ""

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "harness-provenance-"))
})

afterEach(() => {
	rmSync(dir, { recursive: true, force: true })
})

function git(...args: string[]): string {
	// Isolate from the machine's global hooks (e.g. gitleaks on commit).
	return execFileSync(
		"git",
		["-C", dir, "-c", "core.hooksPath=/dev/null", ...args],
		{ encoding: "utf8" },
	)
}

function commitFile(name: string, content: string): void {
	writeFileSync(join(dir, name), content)
	git("add", name)
	git(
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"-q",
		"-m",
		"msg",
	)
}

describe("wasmHash", () => {
	it("hashes a Wasm file with SHA-256", () => {
		const file = join(dir, "contract.wasm")
		writeFileSync(file, "abc")

		expect(wasmHash(file)).toBe(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
		)
	})
})

describe("sourceCommit", () => {
	it("names the checked-out commit", () => {
		git("init", "-q")
		commitFile("a.txt", "one")

		const result = sourceCommit(dir)

		expect(result.commit).toBe(git("rev-parse", "HEAD").trim())
		expect(result.uncommittedChanges).toBe(false)
	})

	it("flags an edit to a tracked file", () => {
		git("init", "-q")
		commitFile("a.txt", "one")
		writeFileSync(join(dir, "a.txt"), "two")

		expect(sourceCommit(dir).uncommittedChanges).toBe(true)
	})

	it("names each changed tracked file", () => {
		git("init", "-q")
		commitFile("a.txt", "one")
		commitFile("with space.txt", "one")
		writeFileSync(join(dir, "a.txt"), "two")
		writeFileSync(join(dir, "with space.txt"), "two")
		writeFileSync(join(dir, "untracked.txt"), "new")

		expect(sourceCommit(dir).changedPaths).toEqual(["a.txt", "with space.txt"])
	})

	it("ignores untracked files", () => {
		git("init", "-q")
		commitFile("a.txt", "one")
		writeFileSync(join(dir, "b.txt"), "new")

		expect(sourceCommit(dir).uncommittedChanges).toBe(false)
	})

	it("stops outside a git checkout", () => {
		expect(() => sourceCommit(dir)).toThrow(/git/)
	})
})

describe("containerBuildReport", () => {
	it("names the reference a compared build matched, and claims nothing more", () => {
		const report = containerBuildReport(
			{
				kind: "compared",
				commit: "c0ffee",
				reference: "ci.sha256",
				referenceSha256: "ab".repeat(32),
			},
			true,
		)

		expect(report).toEqual({
			refuse: false,
			message: `wasm from the container build of commit c0ffee, compared equal with ci.sha256 (sha256 ${"ab".repeat(32)})`,
			wasmBuild: {
				kind: "container",
				comparedWith: "ci.sha256",
				comparedWithSha256: "ab".repeat(32),
			},
		})
		expect(report.message).not.toMatch(/CI/)
	})

	it("says a build was compared with nothing, and records it as native where no comparison is required", () => {
		expect(containerBuildReport({ kind: "none" }, false)).toEqual({
			refuse: false,
			message: "wasm built on this machine, not compared with any reference",
			wasmBuild: { kind: "native" },
		})
	})

	it("refuses a build compared with nothing where a comparison is required", () => {
		const report = containerBuildReport({ kind: "none" }, true)

		expect(report.refuse).toBe(true)
		expect(report.message).toMatch(
			/not compared with any reference.*npm run build:reproducible -- --compare/,
		)
	})

	it("refuses a record that names no comparison, on every network", () => {
		const report = containerBuildReport({ kind: "uncompared" }, false)

		expect(report.refuse).toBe(true)
		expect(report.message).toMatch(/records no comparison/)
	})

	it("refuses files that differ from the compared build, on every network", () => {
		const report = containerBuildReport(
			{ kind: "differs", names: ["share_token", "nav_oracle"] },
			false,
		)

		expect(report.refuse).toBe(true)
		expect(report.message).toMatch(
			/differ from the container build.*share_token, nav_oracle/,
		)
	})

	it("refuses a container build of another commit, on every network", () => {
		const report = containerBuildReport(
			{ kind: "other-commit", built: "c0ffee", checkedOut: "beef" },
			false,
		)

		expect(report.refuse).toBe(true)
		expect(report.message).toMatch(/commit c0ffee.*beef/)
	})
})

const wasmsOf = (file: string): Record<WasmName, string> =>
	Object.fromEntries(WASM_NAMES.map((name) => [name, file])) as Record<
		WasmName,
		string
	>

describe("readProvenance", () => {
	it("combines the commit and every wasm's hash and size", () => {
		git("init", "-q")
		commitFile("a.txt", "one")
		const file = join(dir, "contract.wasm")
		writeFileSync(file, "abc")

		const result = readProvenance(dir, wasmsOf(file))

		expect(result.commit).toBe(git("rev-parse", "HEAD").trim())
		expect(result.uncommittedChanges).toBe(false)
		for (const name of WASM_NAMES) {
			expect(result.wasmHashes[name]).toBe(wasmHash(file))
			expect(result.wasmBytes[name]).toBe(3)
		}
	})

	it("stops outside a git checkout before hashing any wasm", () => {
		const missing = join(dir, "missing.wasm")

		expect(() => readProvenance(dir, wasmsOf(missing))).toThrow(/git/)
	})
})
