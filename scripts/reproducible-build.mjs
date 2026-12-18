import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import {
	CONTAINER_STAMP,
	compareHashes,
	expectedHashes,
	formatHashes,
	installBuild,
	wasmHashes,
} from "./lib/wasm-hashes.mjs"

const USAGE = `usage: npm run build:reproducible -- [--compare <file> [--install]] [--image <tag>]

Builds the checked-out commit's contracts in a pinned Linux x86_64 container,
the way CI builds them, and prints the SHA-256 of each Wasm file. Needs git
and Docker. Uncommitted changes are left out.

  --compare <file>  compare with deployments/<environment>.json, a harness
                    record (deployed.<network>.json) or a sha256sum list,
                    such as the one CI prints, and exit 1 on any difference
  --install         when every file equals <file>, copy the Wasm into
                    target/wasm32v1-none/release, where the deploy uploads
                    from, and record the comparison there
  --image <tag>     reuse an already-built container image instead of
                    rebuilding the Dockerfile (for cached CI runs)`

const IMAGE = "strata-vault-kit-build"
const PLATFORM = "linux/amd64"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const outDir = join(root, "target", "reproducible")
const releaseDir = join(root, "target", "wasm32v1-none", "release")

const fail = (message, code = 1) => {
	console.error(message)
	process.exit(code)
}

function options() {
	try {
		const { values } = parseArgs({
			options: {
				compare: { type: "string" },
				install: { type: "boolean", default: false },
				image: { type: "string" },
				help: { type: "boolean", default: false },
			},
		})
		if (values.help) fail(USAGE, 0)
		if (values.install && values.compare === undefined) {
			fail(
				`--install needs --compare: only a build compared with a reference is installed\n\n${USAGE}`,
				2,
			)
		}
		return values
	} catch (error) {
		return fail(`${error.message}\n\n${USAGE}`, 2)
	}
}

// The child's output goes to stderr, so stdout carries only the hash list.
function spawn(command, args, { input, capture = false } = {}) {
	const result = spawnSync(command, args, {
		input,
		maxBuffer: 1 << 30,
		stdio: [input === undefined ? "inherit" : "pipe", capture ? "pipe" : 2, 2],
	})
	if (result.error?.code === "ENOENT") {
		throw new Error(`${command} is not installed`)
	}
	if (result.error) throw result.error
	if (result.status !== 0) throw new Error(`${command} ${args[0]} failed`)
	return result.stdout
}

const git = (...args) => spawn("git", ["-C", root, ...args], { capture: true })

function sourceCommit() {
	const commit = git("rev-parse", "HEAD").toString().trim()
	const dirty = git("status", "--porcelain", "--untracked-files=no").length > 0
	console.error(
		`building commit ${commit}${dirty ? "; uncommitted changes are left out" : ""}`,
	)
	return commit
}

// Returns the image's ID, so the build runs the image just built from the commit's pins.
function buildImage() {
	const context = git(
		"archive",
		"--format=tar",
		"HEAD",
		"rust-toolchain.toml",
		"scripts/ci/install-tools.sh",
		"scripts/reproducible-build/Dockerfile",
	)
	const scratch = mkdtempSync(join(tmpdir(), "reproducible-build-"))
	try {
		const idFile = join(scratch, "image-id")
		spawn(
			"docker",
			[
				"build",
				"--platform",
				PLATFORM,
				"--tag",
				IMAGE,
				"--iidfile",
				idFile,
				"--file",
				"scripts/reproducible-build/Dockerfile",
				"-",
			],
			{ input: context },
		)
		return readFileSync(idFile, "utf8").trim()
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}
}

// No volume or bind mount, so no write outlives the container but the Wasm it hands back.
function buildContracts(image) {
	const container = spawn(
		"docker",
		[
			"create",
			"--platform",
			PLATFORM,
			"--env",
			"CARGO_TARGET_DIR=/build/target",
			"--workdir",
			"/src",
			image,
			"sh",
			"-c",
			// A build that rewrites Cargo.lock compiled crates the commit does not pin.
			'cp Cargo.lock /tmp/Cargo.lock && stellar contract build && { cmp -s Cargo.lock /tmp/Cargo.lock || { echo "the build changed Cargo.lock" >&2; exit 1; }; } && mkdir /out && cp /build/target/wasm32v1-none/release/*.wasm /out/',
		],
		{ capture: true },
	)
		.toString()
		.trim()
	try {
		spawn("docker", ["cp", "-", `${container}:/`], {
			input: git("archive", "--format=tar", "--prefix=src/", "HEAD"),
		})
		spawn("docker", ["start", "--attach", container])
		rmSync(outDir, { recursive: true, force: true })
		mkdirSync(outDir, { recursive: true })
		spawn("docker", ["cp", `${container}:/out/.`, outDir])
	} finally {
		spawnSync("docker", ["rm", "--force", container], { stdio: "ignore" })
	}
	return wasmHashes(outDir)
}

function compare(built, file, expected) {
	const { equal, different, missing, unchecked } = compareHashes(
		built,
		expected,
	)
	for (const name of different) {
		console.error(
			`different: ${name} is ${built[name]}, ${file} has ${expected[name]}`,
		)
	}
	for (const name of missing) {
		console.error(`missing: ${name} is in ${file} but was not built`)
	}
	if (unchecked.length > 0) {
		console.error(`not in ${file}, not compared: ${unchecked.join(", ")}`)
	}
	console.error(
		`${equal.length} of ${Object.keys(expected).length} hashes equal ${file}`,
	)
	return different.length === 0 && missing.length === 0
}

function main() {
	const { compare: file, install, image } = options()
	const expected = file === undefined ? undefined : expectedHashes(file)
	const commit = sourceCommit()
	const built = buildContracts(image ?? buildImage())
	process.stdout.write(formatHashes(built))
	console.error("the Wasm files are in target/reproducible")
	if (expected === undefined) return 0
	if (!compare(built, file, expected)) {
		if (install) {
			console.error("nothing copied into target/wasm32v1-none/release")
		}
		return 1
	}
	if (install) {
		const referenceName = nameOf(file)
		const names = installBuild(outDir, releaseDir, {
			commit,
			reference: file,
			referenceName,
		})
		console.error(
			`copied ${names.join(", ")} into target/wasm32v1-none/release, with ${CONTAINER_STAMP} recording that they equal ${referenceName}: the deploy uploads them, and refuses to start if any of them changes`,
		)
	}
	return 0
}

// The committed manifest carries this name, so a path outside the checkout keeps only its file name.
function nameOf(file) {
	const inside = relative(root, resolve(file))
	return inside.startsWith("..") || isAbsolute(inside) ? basename(file) : inside
}

try {
	process.exitCode = main()
} catch (error) {
	console.error(error.message)
	process.exitCode = 1
}
