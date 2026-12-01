import { describe, expect, it } from "vitest"

import { seedStep, type HolderPosition } from "./seed-plan.js"

const none = { deposit: false, redeem: false }
const fresh: HolderPosition = { shares: 0n, open: none, previous: none }

describe("seedStep", () => {
	it("subscribes both holders when neither holds shares or a request", () => {
		expect(seedStep([fresh, fresh])).toEqual({
			kind: "subscribe",
			deposit: [true, true],
		})
	})

	it("deposits only for a holder with no deposit in the open epoch yet", () => {
		const deposited = { ...fresh, open: { deposit: true, redeem: false } }
		expect(seedStep([deposited, fresh])).toEqual({
			kind: "subscribe",
			deposit: [false, true],
		})
		expect(seedStep([deposited, deposited])).toEqual({
			kind: "subscribe",
			deposit: [false, false],
		})
	})

	it("finishes a sealed subscription instead of depositing again", () => {
		const sealed = { ...fresh, previous: { deposit: true, redeem: false } }
		expect(seedStep([sealed, sealed])).toEqual({
			kind: "finish",
			claim: [true, true],
		})
	})

	it("claims only the deposit still unclaimed after one holder claimed", () => {
		const claimed = { ...fresh, shares: 5_000n }
		const unclaimed = { ...fresh, previous: { deposit: true, redeem: false } }
		expect(seedStep([claimed, unclaimed])).toEqual({
			kind: "finish",
			claim: [false, true],
		})
	})

	it("skips once a holder holds shares and nothing is left to claim", () => {
		expect(seedStep([fresh, { ...fresh, shares: 1n }])).toEqual({
			kind: "skip",
		})
	})

	it("skips when a holder has a redeem request in the open epoch", () => {
		const redeeming = { ...fresh, open: { deposit: false, redeem: true } }
		expect(seedStep([redeeming, fresh])).toEqual({ kind: "skip" })
	})

	it("skips when a holder has an unclaimed redeem in the previous epoch", () => {
		const redeemed = { ...fresh, previous: { deposit: false, redeem: true } }
		expect(seedStep([fresh, redeemed])).toEqual({ kind: "skip" })
	})
})
