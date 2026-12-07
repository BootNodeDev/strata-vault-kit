import { type Signable } from "./handover.js"

/** One transaction for someone else to sign: who signs it, what it does, and how to sign it. */
export interface ForSigning extends Signable {
	signer: string
	what: string
	// What the signer must know before signing.
	notes: readonly string[]
}

/** The same printout for every command that hands a transaction to a wallet. */
export function printoutOf(tx: ForSigning): string {
	return [
		"",
		`${tx.signer} signs: ${tx.what}`,
		`  decoded from the transaction: ${tx.description}`,
		...tx.notes.map((note) => `  ${note}`),
		`  hash: ${tx.hash}`,
		`  transaction (base64 XDR, unsigned): ${tx.xdr}`,
		"  sign and submit in Stellar Lab, with a wallet extension, a Ledger or a Trezor:",
		`    ${tx.labLink}`,
		"  or with a Ledger from the Stellar CLI:",
		`    ${tx.cliSign}`,
		"Check that the hash your wallet shows is the one above.",
	].join("\n")
}
