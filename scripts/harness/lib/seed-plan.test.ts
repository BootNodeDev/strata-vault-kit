import { describe, expect, it } from "vitest"

import { subscribesHolders } from "./seed-plan.js"

const fresh = { shares: 0n, hasRequest: false }

describe("subscribesHolders", () => {
	it("subscribes in an open epoch when no holder has shares or a request", () => {
		expect(subscribesHolders("Open", [fresh, fresh])).toBe(true)
	})

	it("subscribes in an epoch that has no record yet", () => {
		expect(subscribesHolders(undefined, [fresh, fresh])).toBe(true)
	})

	it("skips once a holder holds shares", () => {
		expect(subscribesHolders("Open", [fresh, { ...fresh, shares: 1n }])).toBe(
			false,
		)
	})

	it("skips when a holder already has a request in the open epoch", () => {
		expect(
			subscribesHolders("Open", [{ ...fresh, hasRequest: true }, fresh]),
		).toBe(false)
	})

	it("skips an epoch that is sealed or priced", () => {
		expect(subscribesHolders("Pending", [fresh, fresh])).toBe(false)
		expect(subscribesHolders("Fulfilled", [fresh, fresh])).toBe(false)
	})
})
