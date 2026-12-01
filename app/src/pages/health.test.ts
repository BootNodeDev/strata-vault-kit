import { type Health } from "@stellar-scaffold/app-lib"
import { describe, expect, it } from "vitest"
import { healthRows } from "./health"

const healthy: Health = {
	setup_open: false,
	token_bound: true,
	oracle_bound: true,
	sole_token_manager: true,
	allowlisted: true,
	identity_ready: true,
	vault_unfrozen: true,
	compliance_bound: true,
	compliance_governed: true,
	decimals_match: true,
	addresses_distinct: true,
	custodian_set: true,
	feed_answers: true,
	feed_valid: true,
	freshness_covers_notice: true,
	min_epoch_duration_set: true,
}

const flags = Object.keys(healthy) as (keyof Health)[]

const failing = (health: Health) =>
	healthRows(health)
		.filter((row) => !row.ok)
		.map((row) => row.flag)

describe("healthRows", () => {
	it("every health flag has a label", () => {
		const rows = healthRows(healthy)

		expect(rows.map((row) => row.flag).sort()).toEqual([...flags].sort())
		for (const row of rows) {
			expect(row.label).not.toBe("")
			expect(row.check).not.toBe("")
		}
	})

	it("passes every row on a healthy vault", () => {
		expect(failing(healthy)).toEqual([])
	})

	it("an open setup is a failing row", () => {
		expect(failing({ ...healthy, setup_open: true })).toEqual(["setup_open"])
	})

	it("names setup as still open on a vault in setup, and finished after", () => {
		const setupLabel = (health: Health) =>
			healthRows(health).find((row) => row.flag === "setup_open")?.label

		expect(setupLabel({ ...healthy, setup_open: true })).toBe(
			"Setup still open",
		)
		expect(setupLabel(healthy)).toBe("Setup finished")
	})

	it.each(flags.filter((flag) => flag !== "setup_open"))(
		"a false %s is a failing row",
		(flag) => {
			expect(failing({ ...healthy, [flag]: false })).toEqual([flag])
		},
	)
})
