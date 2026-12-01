export interface HolderPosition {
	shares: bigint
	hasRequest: boolean
}

// An epoch with no record yet is open. The seed subscribes once: never on top
// of shares or a request a holder already has.
export function subscribesHolders(
	status: string | undefined,
	holders: readonly HolderPosition[],
): boolean {
	return (
		(status ?? "Open") === "Open" &&
		holders.every((h) => h.shares === 0n && !h.hasRequest)
	)
}
