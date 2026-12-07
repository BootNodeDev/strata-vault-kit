export interface Requests {
	deposit: boolean
	redeem: boolean
}

export interface HolderPosition {
	shares: bigint
	open: Requests
	// Unclaimed requests in the epoch before the open one.
	previous: Requests
}

export type SeedStep =
	| { kind: "subscribe"; deposit: boolean[] }
	| { kind: "finish"; claim: boolean[] }
	| { kind: "skip" }

// A seed that stopped partway is finished, never started again.
export function seedStep(holders: readonly HolderPosition[]): SeedStep {
	if (holders.some((h) => h.previous.deposit))
		return { kind: "finish", claim: holders.map((h) => h.previous.deposit) }
	if (holders.some((h) => h.shares > 0n || h.open.redeem || h.previous.redeem))
		return { kind: "skip" }
	return { kind: "subscribe", deposit: holders.map((h) => !h.open.deposit) }
}
