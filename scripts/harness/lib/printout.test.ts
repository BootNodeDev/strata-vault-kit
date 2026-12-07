import { describe, expect, it } from "vitest"

import { printoutOf } from "./printout.js"

describe("printoutOf", () => {
	it("prints the signer, the decoded call, the notes, the hash, both ways to sign and the hash check", () => {
		const text = printoutOf({
			signer: "GOWNER",
			what: "the owner accepts nav_oracle",
			description: "accept_admin_transfer() on nav_oracle C1",
			notes: ["Sign this first."],
			hash: "ab".repeat(32),
			xdr: "AAAA",
			validUntil: new Date(0),
			labLink: "https://lab.stellar.org/x",
			cliSign: "stellar tx sign --sign-with-ledger",
		})

		expect(text.split("\n")).toEqual([
			"",
			"GOWNER signs: the owner accepts nav_oracle",
			"  decoded from the transaction: accept_admin_transfer() on nav_oracle C1",
			"  Sign this first.",
			`  hash: ${"ab".repeat(32)}`,
			"  transaction (base64 XDR, unsigned): AAAA",
			"  sign and submit in Stellar Lab, with a wallet extension, a Ledger or a Trezor:",
			"    https://lab.stellar.org/x",
			"  or with a Ledger from the Stellar CLI:",
			"    stellar tx sign --sign-with-ledger",
			"Check that the hash your wallet shows is the one above.",
		])
	})
})
