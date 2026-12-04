import { createHash } from "node:crypto"
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"

// Records, beside the installed Wasm, what the container build was compared with.
export const CONTAINER_STAMP = "reproducible-build.json"

const SHA256 = /^[0-9a-f]{64}$/

const sha256 = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex")

const sortedKeys = (record) => Object.keys(record).sort()

export const wasmHashes = (dir) =>
	Object.fromEntries(
		readdirSync(dir)
			.filter((name) => name.endsWith(".wasm"))
			.sort()
			.map((name) => [name, sha256(join(dir, name))]),
	)

export const formatHashes = (hashes) =>
	sortedKeys(hashes)
		.map((name) => `${hashes[name]}  ${name}\n`)
		.join("")

// `sha256sum` lines; a path or a CI log's timestamp around them is ignored.
const parseList = (text, file) => {
	const hashes = {}
	for (const line of text.split("\n")) {
		const match = line.match(/(?:^|\s)([0-9a-f]{64}) [ *](\S+\.wasm)\s*$/)
		if (match === null) continue
		const [, hash, path] = match
		const name = basename(path)
		if (name in hashes && hashes[name] !== hash) {
			throw new Error(`${file} gives ${name} two different hashes`)
		}
		hashes[name] = hash
	}
	return hashes
}

// A manifest keeps each hash as `wasmSha256`; a harness record, in `wasmHashes`.
const parseJson = (text, file) => {
	const json = JSON.parse(text)
	const entries = [
		...Object.entries(json.contracts ?? {}),
		...Object.entries(json.code ?? {}),
	]
		.filter(([, entry]) => entry.wasmSha256 !== undefined)
		.map(([name, entry]) => [name, entry.wasmSha256])
		.concat(Object.entries(json.wasmHashes ?? {}))
	for (const [name, hash] of entries) {
		if (!SHA256.test(hash)) {
			throw new Error(`${file}: ${name}'s hash is not a SHA-256`)
		}
	}
	return Object.fromEntries(
		entries.map(([name, hash]) => [`${name}.wasm`, hash]),
	)
}

// From deployments/<environment>.json, deployed.<network>.json or a `sha256sum` list.
export function expectedHashes(file) {
	const text = readFileSync(file, "utf8")
	const hashes = file.endsWith(".json")
		? parseJson(text, file)
		: parseList(text, file)
	if (Object.keys(hashes).length === 0) {
		throw new Error(`${file} names no Wasm hash`)
	}
	return hashes
}

export function compareHashes(built, expected) {
	const names = sortedKeys(expected)
	return {
		equal: names.filter((name) => built[name] === expected[name]),
		different: names.filter(
			(name) => name in built && built[name] !== expected[name],
		),
		missing: names.filter((name) => !(name in built)),
		unchecked: sortedKeys(built).filter((name) => !(name in expected)),
	}
}

// The record goes first, so a copy that stops half-way leaves files the deploy refuses.
export function installBuild(
	fromDir,
	releaseDir,
	{ commit, reference, referenceName = reference },
) {
	if (reference === undefined) {
		throw new Error(
			"only a compared build is installed: pass --compare with a reference",
		)
	}
	const built = wasmHashes(fromDir)
	const { equal, different, missing } = compareHashes(
		built,
		expectedHashes(reference),
	)
	if (different.length > 0 || missing.length > 0) {
		throw new Error(
			`nothing installed: ${[...different, ...missing].join(", ")} not equal to ${reference}`,
		)
	}
	const stamp = {
		commit,
		comparedWith: referenceName,
		comparedWithSha256: sha256(reference),
		files: Object.fromEntries(equal.map((name) => [name, built[name]])),
	}
	mkdirSync(releaseDir, { recursive: true })
	writeFileSync(
		join(releaseDir, CONTAINER_STAMP),
		`${JSON.stringify(stamp, null, 2)}\n`,
	)
	for (const name of equal) {
		copyFileSync(join(fromDir, name), join(releaseDir, name))
	}
	return equal
}

const readStamp = (file) => {
	try {
		const stamp = JSON.parse(readFileSync(file, "utf8"))
		const compared =
			typeof stamp.commit === "string" &&
			typeof stamp.comparedWith === "string" &&
			SHA256.test(stamp.comparedWithSha256) &&
			typeof stamp.files === "object" &&
			stamp.files !== null
		return compared ? stamp : undefined
	} catch {
		return undefined
	}
}

// Checks the deploy's files against the record installBuild wrote.
export function containerBuildStatus(releaseDir, files, commit) {
	const file = join(releaseDir, CONTAINER_STAMP)
	if (!existsSync(file)) return { kind: "none" }
	const stamp = readStamp(file)
	if (stamp === undefined) return { kind: "uncompared" }
	const names = Object.entries(files)
		.filter(([, path]) => stamp.files[basename(path)] !== sha256(path))
		.map(([name]) => name)
	if (names.length > 0) return { kind: "differs", names }
	if (stamp.commit !== commit) {
		return { kind: "other-commit", built: stamp.commit, checkedOut: commit }
	}
	return {
		kind: "compared",
		commit: stamp.commit,
		reference: stamp.comparedWith,
		referenceSha256: stamp.comparedWithSha256,
	}
}
