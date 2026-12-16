import { describe, expect, it } from "vitest"

import {
	CLAIMS_ARGUMENTS,
	DEPLOY_ARGUMENTS,
	EXTEND_ARGUMENTS,
	HANDOVER_ARGUMENTS,
	MULTISIG_APPLY_ARGUMENTS,
	MULTISIG_VERIFY_ARGUMENTS,
	refuseUnknownArguments,
} from "./arguments.js"

describe("refuseUnknownArguments", () => {
	it.each([
		["the deploy", DEPLOY_ARGUMENTS],
		["the hand-over", HANDOVER_ARGUMENTS],
		["the claims command", CLAIMS_ARGUMENTS],
	])("refuses a misspelt --dry-run for %s before anything runs", (_, known) => {
		for (const typo of ["--dryrun", "--dry_run", "-dry-run", "dry-run"])
			expect(() =>
				refuseUnknownArguments(["--network", "mainnet", typo], known),
			).toThrow(`unknown argument "${typo}": nothing was done`)
	})

	it("passes each command's own arguments", () => {
		expect(() =>
			refuseUnknownArguments(
				["--network", "mainnet", "--dry-run"],
				DEPLOY_ARGUMENTS,
			),
		).not.toThrow()
		expect(() =>
			refuseUnknownArguments(
				[
					"--network",
					"mainnet",
					"--delete-keys",
					"--accept-report",
					"1@2",
					"--accept-cleared",
					"unknown@3",
				],
				HANDOVER_ARGUMENTS,
			),
		).not.toThrow()
		expect(() =>
			refuseUnknownArguments(["--network", "mainnet"], CLAIMS_ARGUMENTS),
		).not.toThrow()
		expect(() =>
			refuseUnknownArguments(
				["--config", "r.json", "--env", "production", "--days", "90"],
				EXTEND_ARGUMENTS,
			),
		).not.toThrow()
	})

	it("keeps verify and apply to their own arguments", () => {
		expect(() =>
			refuseUnknownArguments(
				["--network", "testnet", "--config", "c.json"],
				MULTISIG_VERIFY_ARGUMENTS,
			),
		).not.toThrow()
		expect(() =>
			refuseUnknownArguments(["--send"], MULTISIG_VERIFY_ARGUMENTS),
		).toThrow('unknown argument "--send"')
		expect(() =>
			refuseUnknownArguments(["--file", "m.json"], MULTISIG_VERIFY_ARGUMENTS),
		).toThrow('unknown argument "--file"')
		expect(() =>
			refuseUnknownArguments(
				["--network", "testnet", "--config", "c", "--file", "m", "--send"],
				MULTISIG_APPLY_ARGUMENTS,
			),
		).not.toThrow()
	})

	it("refuses an option without its value, and one command's flag on another", () => {
		expect(() =>
			refuseUnknownArguments(["--network", "--dry-run"], DEPLOY_ARGUMENTS),
		).toThrow("--network needs a value")
		expect(() =>
			refuseUnknownArguments(["--delete-keys"], CLAIMS_ARGUMENTS),
		).toThrow('unknown argument "--delete-keys"')
	})
})
