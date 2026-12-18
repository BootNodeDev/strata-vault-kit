import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

export const SCOPED_DIRS = ["contracts", "crates"]

export const DOC_PINS = [
	{
		path: "docs/THREAT_MODEL.md",
		pattern:
			/The kit's ten contracts at (?:`[^`]+` )?commit\s+`([0-9a-f]{7,40})`:/,
	},
	{
		path: "docs/STRIDE-threat-model.md",
		pattern: /It covers the code at (?:`[^`]+` )?commit\s+`([0-9a-f]{7,40})`/,
	},
	{
		path: "docs/MONITORING_PLAN.md",
		pattern:
			/Getter, event and entrypoint names are those of the contracts at (?:`[^`]+` )?commit\s+`([0-9a-f]{7,40})`\./,
	},
]

const MATRIX_HEADING = "## Threat-to-test matrix"
const MATRIX_ENTRY_RE =
	/`((?:contracts|crates|scripts|app|app-lib)\/[^`:]+)::([^`]+)`/g

/**
 * Returns true for non-test Rust source files under `contracts/` or `crates/`.
 * Excludes test directories, `test.rs`, `test_*.rs`, and the test double
 * `crates/allowlist-verifier`.
 */
export function isProductionRustFile(filePath) {
	const normalized = filePath.replaceAll("\\", "/")
	if (!SCOPED_DIRS.some((dir) => normalized.startsWith(`${dir}/`))) {
		return false
	}
	if (!normalized.endsWith(".rs")) return false
	if (normalized.startsWith("crates/allowlist-verifier/")) return false
	const segments = normalized.split("/")
	if (
		segments.includes("test") ||
		segments.includes("tests") ||
		segments.includes("proptest-regressions")
	) {
		return false
	}
	const base = segments[segments.length - 1]
	if (base === "test.rs" || /^test_.+\.rs$/.test(base)) return false
	return true
}

/**
 * Extracts the pinned commit SHA from a document using its pattern.
 */
export function extractPinnedCommit(text, pattern, docPath) {
	const match = text.match(pattern)
	if (!match?.[1]) {
		throw new Error(`${docPath}: could not find pinned commit SHA`)
	}
	return match[1]
}

function runGit(root, args, { encoding = "utf8" } = {}) {
	const result = spawnSync("git", ["-C", root, ...args], {
		encoding,
		maxBuffer: 1 << 28,
		stdio: ["ignore", "pipe", "pipe"],
	})
	if (result.error) throw result.error
	return result
}

function sha256File(filePath) {
	return createHash("sha256").update(readFileSync(filePath)).digest("hex")
}

function hashFileMap(dir, relPaths) {
	const map = new Map()
	for (const relPath of [...relPaths].sort()) {
		map.set(relPath, sha256File(join(dir, relPath)))
	}
	return map
}

function diffFileMaps(pinMap, currentMap) {
	const changed = []
	const allKeys = new Set([...pinMap.keys(), ...currentMap.keys()])
	for (const key of [...allKeys].sort()) {
		const pinHash = pinMap.get(key)
		const curHash = currentMap.get(key)
		if (pinHash === undefined) changed.push(`added ${key}`)
		else if (curHash === undefined) changed.push(`deleted ${key}`)
		else if (pinHash !== curHash) changed.push(`modified ${key}`)
	}
	return changed
}

function extractCommitProductionTree(root, commit, destDir) {
	const exists = runGit(root, ["cat-file", "-e", `${commit}^{commit}`])
	if (exists.status !== 0) {
		throw new Error(
			`commit ${commit} is not available in git history (ensure full fetch-depth: 0)`,
		)
	}
	const listed = runGit(root, [
		"ls-tree",
		"-r",
		"--name-only",
		commit,
		"--",
		...SCOPED_DIRS,
	])
	if (listed.status !== 0) {
		throw new Error(`git ls-tree failed for ${commit}: ${listed.stderr.trim()}`)
	}
	const files = listed.stdout
		.split("\n")
		.filter((line) => line.length > 0 && isProductionRustFile(line))

	const rawDir = mkdtempSync(join(tmpdir(), "doc-pins-raw-"))
	try {
		const archive = runGit(
			root,
			["archive", "--format=tar", commit, "--", ...SCOPED_DIRS],
			{ encoding: "buffer" },
		)
		if (archive.status !== 0) {
			throw new Error(`git archive failed for ${commit}`)
		}
		const untar = spawnSync("tar", ["-x", "-C", rawDir], {
			input: archive.stdout,
			stdio: ["pipe", "ignore", "pipe"],
		})
		if (untar.error) throw untar.error
		if (untar.status !== 0) {
			throw new Error(`tar extract failed for ${commit}: ${untar.stderr}`)
		}
		for (const rel of files) {
			const target = join(destDir, rel)
			cpSync(join(rawDir, rel), target, { recursive: true })
		}
	} finally {
		rmSync(rawDir, { recursive: true, force: true })
	}
	return hashFileMap(destDir, files)
}

function extractWorktreeProductionTree(root, destDir) {
	const listed = runGit(root, [
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"--",
		...SCOPED_DIRS,
	])
	if (listed.status !== 0) {
		throw new Error(`git ls-files failed: ${listed.stderr.trim()}`)
	}
	const files = [...new Set(listed.stdout.split("\n"))]
		.filter((line) => line.length > 0 && isProductionRustFile(line))
		.filter((rel) => {
			const full = join(root, rel)
			return existsSync(full) && statSync(full).isFile()
		})
		.sort()

	for (const rel of files) {
		cpSync(join(root, rel), join(destDir, rel), { recursive: true })
	}
	return hashFileMap(destDir, files)
}

/**
 * Counts Rust code lines in `dir` with `tokei -o json`.
 */
export function runTokei(dir, { tokeiBin = "tokei" } = {}) {
	const result = spawnSync(tokeiBin, ["-o", "json", dir], {
		encoding: "utf8",
		maxBuffer: 1 << 24,
		stdio: ["ignore", "pipe", "pipe"],
	})
	if (result.error) {
		if (result.error.code === "ENOENT") {
			throw new Error(
				`${tokeiBin} is not installed (run scripts/ci/install-tools.sh tokei in CI or install tokei locally)`,
			)
		}
		throw result.error
	}
	if (result.status !== 0) {
		throw new Error(
			`${tokeiBin} failed (exit ${result.status}): ${result.stderr.trim()}`,
		)
	}
	let parsed
	try {
		parsed = JSON.parse(result.stdout)
	} catch (error) {
		throw new Error(`${tokeiBin} returned invalid JSON: ${error.message}`)
	}
	const code = parsed?.Rust?.code
	if (typeof code !== "number") {
		throw new Error(`${tokeiBin} JSON output did not contain numeric Rust.code`)
	}
	return code
}

/**
 * Validates every `` `path::test_name` `` entry inside THREAT_MODEL.md's
 * threat-to-test matrix against the repository working tree.
 */
export function checkThreatModelMatrix(
	root,
	threatModelPath = "docs/THREAT_MODEL.md",
) {
	const fullPath = resolve(root, threatModelPath)
	if (!existsSync(fullPath)) {
		return { count: 0, errors: [`${threatModelPath}: file not found`] }
	}
	const text = readFileSync(fullPath, "utf8")
	const start = text.indexOf(MATRIX_HEADING)
	if (start === -1) {
		return {
			count: 0,
			errors: [`${threatModelPath}: missing "${MATRIX_HEADING}" section`],
		}
	}
	const afterHeading = text.slice(start + MATRIX_HEADING.length)
	const nextHeadingOffset = afterHeading.search(/\n## /)
	const section =
		nextHeadingOffset === -1
			? afterHeading
			: afterHeading.slice(0, nextHeadingOffset)

	const entries = [...section.matchAll(MATRIX_ENTRY_RE)]
	if (entries.length === 0) {
		return {
			count: 0,
			errors: [
				`${threatModelPath}: no test references found in "${MATRIX_HEADING}"`,
			],
		}
	}

	const fileCache = new Map()
	const errors = []
	for (const [, relPath, rawName] of entries) {
		const target = resolve(root, relPath)
		if (!existsSync(target)) {
			errors.push(`${threatModelPath}: missing file ${relPath} (${rawName})`)
			continue
		}
		if (!fileCache.has(target)) {
			fileCache.set(target, readFileSync(target, "utf8"))
		}
		const cleanName = rawName.trim().replace(/^"(.*)"$/, "$1")
		if (!fileCache.get(target).includes(cleanName)) {
			errors.push(
				`${threatModelPath}: test "${cleanName}" not found in ${relPath}`,
			)
		}
	}
	return { count: entries.length, errors }
}

/**
 * Checks that every living security doc's pinned commit matches the working
 * tree's non-test Rust files and `tokei` SLOC, and that THREAT_MODEL.md's
 * threat-to-test matrix resolves cleanly.
 */
export function checkDocPins(
	root,
	{
		docPins = DOC_PINS,
		tokeiBin = "tokei",
		threatModelPath = "docs/THREAT_MODEL.md",
	} = {},
) {
	const workDir = mkdtempSync(join(tmpdir(), "doc-pins-"))
	const errors = []
	const results = []
	try {
		const currentDir = join(workDir, "current")
		const currentMap = extractWorktreeProductionTree(root, currentDir)
		const currentSloc = runTokei(currentDir, { tokeiBin })
		const commitCache = new Map()

		for (const { path: docPath, pattern } of docPins) {
			const fullPath = resolve(root, docPath)
			if (!existsSync(fullPath)) {
				errors.push(`${docPath}: file not found`)
				continue
			}
			let pin
			try {
				pin = extractPinnedCommit(
					readFileSync(fullPath, "utf8"),
					pattern,
					docPath,
				)
			} catch (error) {
				errors.push(error.message)
				continue
			}

			let cached = commitCache.get(pin)
			if (!cached) {
				const pinDir = join(workDir, `pin-${pin}`)
				try {
					const pinMap = extractCommitProductionTree(root, pin, pinDir)
					const pinSloc = runTokei(pinDir, { tokeiBin })
					cached = { pinMap, pinSloc }
				} catch (error) {
					cached = { error: error.message }
				}
				commitCache.set(pin, cached)
			}

			if (cached.error) {
				errors.push(`${docPath}: pin ${pin}: ${cached.error}`)
				results.push({
					path: docPath,
					pin,
					pinSloc: null,
					currentSloc,
					changed: [],
					ok: false,
				})
				continue
			}

			const changed = diffFileMaps(cached.pinMap, currentMap)
			const slocMatches = cached.pinSloc === currentSloc
			const docErrors = []
			if (changed.length > 0) {
				docErrors.push(
					`${docPath}: pin ${pin} differs from working tree in ${changed.length} non-test Rust file(s): ${changed.join(", ")}`,
				)
			}
			if (!slocMatches) {
				docErrors.push(
					`${docPath}: pin ${pin} has ${cached.pinSloc} non-test Rust SLOC (tokei), working tree has ${currentSloc}`,
				)
			}
			errors.push(...docErrors)
			results.push({
				path: docPath,
				pin,
				pinSloc: cached.pinSloc,
				currentSloc,
				changed,
				ok: docErrors.length === 0,
			})
		}

		const matrix = checkThreatModelMatrix(root, threatModelPath)
		errors.push(...matrix.errors)

		return {
			ok: errors.length === 0,
			currentSloc,
			results,
			matrixCount: matrix.count,
			errors,
		}
	} finally {
		rmSync(workDir, { recursive: true, force: true })
	}
}
