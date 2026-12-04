import { describe, expect, it } from "vitest"

import { type Connected } from "./clients.js"
import { waitForNotice } from "./notice.js"

const NOTICE_NOT_ELAPSED = 6001

const connected = (noticeSecs: number): Connected =>
	({ net: { vault: { notice_secs: noticeSecs } } }) as unknown as Connected

// A vault whose pricing the notice holds for the first `held` tries.
function readerHeldFor(held: number) {
	let tries = 0
	return {
		spec: {
			errorCases: () => [
				{ name: () => "NoticeNotElapsed", value: () => NOTICE_NOT_ELAPSED },
			],
		},
		fulfill_epoch: () => {
			tries += 1
			return Promise.resolve(
				tries <= held
					? {
							result: undefined,
							simulation: {
								error: `HostError: Error(Contract, #${NOTICE_NOT_ELAPSED})`,
							},
						}
					: { result: 2n },
			)
		},
	}
}

type Reader = Parameters<typeof waitForNotice>[1]

describe("waitForNotice", () => {
	it("returns at once when the first try is not held", async () => {
		const reader = readerHeldFor(0) as unknown as Reader
		await expect(
			waitForNotice(connected(10), reader, 3n),
		).resolves.toBeUndefined()
	})

	it("fails when a notice of 0 holds the first try after the report", async () => {
		const reader = readerHeldFor(1) as unknown as Reader
		await expect(waitForNotice(connected(0), reader, 3n)).rejects.toThrow(
			"a notice of 0 still held epoch 3",
		)
	})
})
