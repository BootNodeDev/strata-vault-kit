import { describe, expect, it } from "vitest"
import indexHtml from "../index.html?raw"

describe("usage tracker tag", () => {
	it("keeps URL fragments out of what it sends", () => {
		const page = new DOMParser().parseFromString(indexHtml, "text/html")
		const tag = page.querySelector("script[data-website-id]")

		expect(tag).not.toBeNull()
		expect(tag?.getAttribute("data-exclude-hash")).toBe("true")
	})
})
