import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { checkDocPins } from "./lib/doc-pins.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

let report
try {
	report = checkDocPins(root, { tokeiBin: process.env.TOKEI_BIN || "tokei" })
} catch (error) {
	console.error(`doc-pins check failed: ${error.message}`)
	process.exit(1)
}

for (const result of report.results) {
	const sloc =
		result.pinSloc === null
			? "unreadable"
			: `${result.pinSloc} vs ${result.currentSloc} SLOC`
	const status = result.ok ? "OK" : "FAIL"
	console.log(`${status}: ${result.path} (pin ${result.pin}, ${sloc})`)
}
console.log(
	`matrix: checked ${report.matrixCount} reference(s) in docs/THREAT_MODEL.md`,
)

if (!report.ok) {
	console.error("")
	for (const err of report.errors) {
		console.error(`ERROR: ${err}`)
	}
	console.error(
		"\nUpdate the affected security docs after reviewing the contract changes, then bump each pinned commit SHA.",
	)
	process.exit(1)
}
