import { spawnSync } from "node:child_process"
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"
import {
	DOC_PINS,
	checkDocPins,
	checkThreatModelMatrix,
	extractPinnedCommit,
	isProductionRustFile,
} from "./doc-pins.mjs"

const dirsToClean = []

function makeTempDir(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix))
	dirsToClean.push(dir)
	return dir
}

function write(root, rel, content) {
	const full = join(root, rel)
	mkdirSync(dirname(full), { recursive: true })
	writeFileSync(full, content)
}

function git(root, ...args) {
	const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
	if (res.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`)
	}
	return res.stdout.trim()
}

// Counts non-blank, non-comment Rust lines using Node so unit tests run
// even when tokei is absent; scripts/check-doc-pins.mjs requires real tokei.
function makeStubTokei() {
	const dir = makeTempDir("doc-pins-stub-tokei-")
	const bin = join(dir, "tokei")
	writeFileSync(
		bin,
		`#!/usr/bin/env node
const fs = require("node:fs")
const path = require("node:path")
const target = process.argv[process.argv.length - 1]
function walk(d) {
	let total = 0
	for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
		const p = path.join(d, entry.name)
		if (entry.isDirectory()) total += walk(p)
		else if (p.endsWith(".rs")) {
			const lines = fs.readFileSync(p, "utf8").split("\\n")
			total += lines.filter((l) => l.trim() && !l.trim().startsWith("//")).length
		}
	}
	return total
}
console.log(JSON.stringify({ Rust: { code: walk(target) } }))
`,
	)
	chmodSync(bin, 0o755)
	return bin
}

function initFixtureRepo() {
	const root = makeTempDir("doc-pins-repo-")
	git(root, "init", "-b", "main")
	git(root, "config", "user.email", "test@example.com")
	git(root, "config", "user.name", "Test")
	git(root, "config", "commit.gpgsign", "false")

	write(root, "contracts/vault/src/lib.rs", "pub fn enter() {}\n")
	write(
		root,
		"contracts/vault/src/test/entry.rs",
		"#[test]\nfn it_enters() {}\n",
	)
	write(root, "crates/shared/src/lib.rs", "pub fn helper() {}\n")
	write(root, "crates/allowlist-verifier/src/lib.rs", "pub fn stub() {}\n")
	git(root, "add", ".")
	git(root, "commit", "--no-verify", "-m", "initial")
	const baseSha = git(root, "rev-parse", "--short=7", "HEAD")

	write(
		root,
		"docs/THREAT_MODEL.md",
		[
			"# Threat model",
			`- **Contracts.** The kit's ten contracts at \`main\` commit \`${baseSha}\`:`,
			"## Threat-to-test matrix",
			"| Threat | Test |",
			"| --- | --- |",
			"| O1 | `contracts/vault/src/test/entry.rs::it_enters` |",
			"## Known limits",
		].join("\n"),
	)
	write(
		root,
		"docs/STRIDE-threat-model.md",
		`# STRIDE\n\nIt covers the code at \`main\` commit \`${baseSha}\` (the \`tranche3\` tag).\n`,
	)
	write(
		root,
		"docs/MONITORING_PLAN.md",
		`# Monitoring\n\nGetter, event and entrypoint names are those of the contracts at \`main\` commit\n\`${baseSha}\`.\n`,
	)
	git(root, "add", "docs")
	git(root, "commit", "--no-verify", "-m", "add docs")

	return { root, baseSha }
}

const hasTokei =
	spawnSync("tokei", ["--version"], { stdio: "ignore" }).status === 0

afterEach(() => {
	while (dirsToClean.length > 0) {
		rmSync(dirsToClean.pop(), { recursive: true, force: true })
	}
})

describe("isProductionRustFile", () => {
	it("keeps non-test contract and crate Rust files", () => {
		expect(isProductionRustFile("contracts/async-vault/src/deposit.rs")).toBe(
			true,
		)
		expect(isProductionRustFile("crates/strata-timelock/src/clock.rs")).toBe(
			true,
		)
	})

	it("excludes tests, test doubles, examples, and non-Rust files", () => {
		expect(
			isProductionRustFile("contracts/async-vault/src/test/cancel.rs"),
		).toBe(false)
		expect(isProductionRustFile("contracts/share-token/src/test.rs")).toBe(
			false,
		)
		expect(
			isProductionRustFile("contracts/share-token/src/test_properties.rs"),
		).toBe(false)
		expect(
			isProductionRustFile("crates/strata-bindings/tests/spec_docs.rs"),
		).toBe(false)
		expect(isProductionRustFile("crates/allowlist-verifier/src/lib.rs")).toBe(
			false,
		)
		expect(isProductionRustFile("examples/sep40-consumer/src/lib.rs")).toBe(
			false,
		)
		expect(isProductionRustFile("contracts/async-vault/Cargo.toml")).toBe(false)
	})
})

describe("extractPinnedCommit", () => {
	it("extracts pins matching all living doc patterns", () => {
		const sha = "f669377"
		expect(
			extractPinnedCommit(
				`The kit's ten contracts at \`main\` commit \`${sha}\`:`,
				DOC_PINS[0].pattern,
				DOC_PINS[0].path,
			),
		).toBe(sha)
		expect(
			extractPinnedCommit(
				`It covers the code at \`main\` commit \`${sha}\` (the \`tranche3\` tag).`,
				DOC_PINS[1].pattern,
				DOC_PINS[1].path,
			),
		).toBe(sha)
		expect(
			extractPinnedCommit(
				`Getter, event and entrypoint names are those of the contracts at \`main\` commit\n\`${sha}\`.`,
				DOC_PINS[2].pattern,
				DOC_PINS[2].path,
			),
		).toBe(sha)
	})

	it("fails loudly if a doc drops its commit pin", () => {
		expect(() =>
			extractPinnedCommit(
				"# Threat model without a pin",
				DOC_PINS[0].pattern,
				DOC_PINS[0].path,
			),
		).toThrow(/could not find pinned commit SHA/)
	})
})

describe("checkDocPins", () => {
	it("passes when pinned commits, SLOC, and matrix entries all match", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		const report = checkDocPins(root, { tokeiBin })

		expect(report.ok).toBe(true)
		expect(report.errors).toEqual([])
		expect(report.currentSloc).toBe(2)
		expect(report.matrixCount).toBe(1)
	})

	it("ignores test-only and allowlist-verifier edits", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		write(
			root,
			"contracts/vault/src/test/entry.rs",
			"#[test]\nfn it_enters() {}\n#[test]\nfn extra() {}\n",
		)
		write(root, "contracts/vault/src/test_extra.rs", "#[test]\nfn more() {}\n")
		write(
			root,
			"crates/allowlist-verifier/src/lib.rs",
			"pub fn stub() {}\npub fn stub2() {}\n",
		)

		expect(checkDocPins(root, { tokeiBin }).ok).toBe(true)
	})

	it("fails when a non-test Rust file changes SLOC", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		write(
			root,
			"contracts/vault/src/lib.rs",
			"pub fn enter() {}\npub fn exit() {}\n",
		)

		const report = checkDocPins(root, { tokeiBin })
		expect(report.ok).toBe(false)
		expect(report.errors.some((e) => e.includes("2 non-test Rust SLOC"))).toBe(
			true,
		)
		expect(
			report.errors.some((e) =>
				e.includes("modified contracts/vault/src/lib.rs"),
			),
		).toBe(true)
	})

	it("fails when a non-test Rust file changes content without changing SLOC", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		write(root, "contracts/vault/src/lib.rs", "pub fn leave() {}\n")

		const report = checkDocPins(root, { tokeiBin })
		expect(report.ok).toBe(false)
		expect(
			report.errors.some((e) =>
				e.includes("modified contracts/vault/src/lib.rs"),
			),
		).toBe(true)
	})

	it("fails when an untracked non-test Rust file is added", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		write(root, "contracts/vault/src/extra.rs", "pub fn extra() {}\n")

		const report = checkDocPins(root, { tokeiBin })
		expect(report.ok).toBe(false)
		expect(
			report.errors.some((e) =>
				e.includes("added contracts/vault/src/extra.rs"),
			),
		).toBe(true)
	})

	it("fails when a pinned commit does not exist in history", () => {
		const { root } = initFixtureRepo()
		const tokeiBin = makeStubTokei()

		write(
			root,
			"docs/STRIDE-threat-model.md",
			"# STRIDE\n\nIt covers the code at `main` commit `deadbeef`.\n",
		)

		const report = checkDocPins(root, { tokeiBin })
		expect(report.ok).toBe(false)
		expect(report.errors.some((e) => e.includes("deadbeef"))).toBe(true)
	})

	it("fails when a matrix entry names a missing file or test", () => {
		const { root } = initFixtureRepo()
		write(
			root,
			"docs/THREAT_MODEL.md",
			[
				"## Threat-to-test matrix",
				"| O1 | `contracts/vault/src/test/missing.rs::nope` |",
				"| O2 | `contracts/vault/src/test/entry.rs::renamed_test` |",
				"## Known limits",
			].join("\n"),
		)

		const res = checkThreatModelMatrix(root)
		expect(res.count).toBe(2)
		expect(res.errors).toHaveLength(2)
		expect(res.errors[0]).toContain("missing file")
		expect(res.errors[1]).toContain("renamed_test")
	})

	it("fails loudly if tokei is not installed", () => {
		const { root } = initFixtureRepo()

		expect(() =>
			checkDocPins(root, { tokeiBin: "nonexistent-tokei-binary" }),
		).toThrow(/is not installed/)
	})

	it.skipIf(!hasTokei)("detects SLOC drift with the real tokei binary", () => {
		const { root } = initFixtureRepo()
		expect(checkDocPins(root).ok).toBe(true)

		write(
			root,
			"crates/shared/src/lib.rs",
			"pub fn helper() {}\npub fn more() {}\n",
		)
		const drifted = checkDocPins(root)
		expect(drifted.ok).toBe(false)
		expect(
			drifted.errors.some((e) =>
				e.includes("has 2 non-test Rust SLOC (tokei), working tree has 3"),
			),
		).toBe(true)
	})
})
