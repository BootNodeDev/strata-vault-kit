import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { type SignedClaim } from "../../../app-lib/clients/identity_registry/dist/index.js"
import { PACKAGE_ROOT } from "./deployment.js"
import { type NetworkName } from "./network.js"

/** A claim kept for a wallet: public, so a later run rebuilds its transaction without a key. */
export interface KeptClaim {
	identity: string
	// The public part of the key that signed it.
	key: string
	nonce: number
	validUntil: string
	signedAt: string
	claim: {
		topic: number
		scheme: number
		issuer: string
		signature: string
		data: string
		uri: string
	}
}

/** Every key the command has made, by public part, and each wallet's latest claim. */
export interface ClaimsRecord {
	keys: Array<{ publicKey: string; madeAt: string }>
	claims: Record<string, KeptClaim>
}

// Beside the deployment record, and ignored by git like it.
export const claimsRecordFile = (
	network: NetworkName,
	dir = PACKAGE_ROOT,
): string => join(dir, `deployed.${network}.claims.json`)

export function readClaimsRecord(file: string): ClaimsRecord {
	if (!existsSync(file)) return { keys: [], claims: {} }
	return JSON.parse(readFileSync(file, "utf8")) as ClaimsRecord
}

export function writeClaimsRecord(file: string, record: ClaimsRecord): void {
	writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
}

export const keptOf = (
	claim: SignedClaim,
	extra: Omit<KeptClaim, "claim">,
): KeptClaim => ({
	...extra,
	claim: {
		topic: claim.topic,
		scheme: claim.scheme,
		issuer: claim.issuer,
		signature: claim.signature.toString("hex"),
		data: claim.data.toString("hex"),
		uri: claim.uri,
	},
})

export const signedClaimOf = ({ claim }: KeptClaim): SignedClaim => ({
	topic: claim.topic,
	scheme: claim.scheme,
	issuer: claim.issuer,
	signature: Buffer.from(claim.signature, "hex"),
	data: Buffer.from(claim.data, "hex"),
	uri: claim.uri,
})
