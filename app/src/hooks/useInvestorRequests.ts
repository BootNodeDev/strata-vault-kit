import {
	type Amount,
	type DepositRequest,
	type EpochInfo,
	type EpochStatus,
	type LedgerRead,
	type Price,
	type RedeemRequest,
	readContract,
	readEpochRequests,
} from "@stellar-scaffold/app-lib"
import { skipToken, useQuery } from "@tanstack/react-query"
import { addresses } from "../config/addresses"
import { asyncVault } from "../config/clients"
import { useWallet } from "./useWallet"

const FIRST_EPOCH = 1n

export const investorRequestsKey = (address: string | undefined) =>
	["investor", "requests", address] as const

export type RequestSide = "deposit" | "redeem"

export type InvestorRequest = {
	epochId: bigint
	side: RequestSide
	epochStatus: EpochStatus
	sharePrice: Price
	amount: Amount
	claimed: boolean
	priceableAt: bigint
	closedAt: bigint
	// Restored with its value by the next transaction that touches it.
	archived?: boolean
}

export type UnreadableRequest = {
	epochId: bigint
	side: RequestSide
}

export type ClassifiedRequest =
	| { kind: "absent" }
	| { kind: "unreadable"; request: UnreadableRequest }
	| { kind: "present"; request: InvestorRequest }

export function classifyRequest(
	read: LedgerRead<DepositRequest | RedeemRequest>,
	side: RequestSide,
	epochId: bigint,
	epoch: EpochInfo,
): ClassifiedRequest {
	if (read.kind === "unreadable")
		return { kind: "unreadable", request: { epochId, side } }
	if (read.value === null) return { kind: "absent" }

	const amount = "amount" in read.value ? read.value.amount : read.value.shares
	const request: InvestorRequest = {
		epochId,
		side,
		epochStatus: epoch.status,
		sharePrice: epoch.share_price as Price,
		amount: amount as Amount,
		claimed: read.value.claimed,
		priceableAt: epoch.priceable_at,
		closedAt: epoch.closed_at,
	}
	if (read.kind === "archived") request.archived = true

	return { kind: "present", request }
}

export type InvestorRequestsRead =
	| { status: "disconnected" }
	| { status: "checking" }
	| { status: "unreadable" }
	| {
			status: "loaded"
			requests: InvestorRequest[]
			unreadable: UnreadableRequest[]
	  }

export async function fetchInvestorRequests(
	controller: string,
): Promise<InvestorRequestsRead> {
	const vault = await asyncVault()
	const currentEpoch = await readContract(() => vault.current_epoch())
	if (currentEpoch.kind !== "value") return { status: "unreadable" }

	const epochIds: bigint[] = []
	for (let epochId = FIRST_EPOCH; epochId <= currentEpoch.value; epochId++)
		epochIds.push(epochId)

	const epochReads = await readEpochRequests(
		addresses.async_vault,
		controller,
		epochIds,
	)

	const requests: InvestorRequest[] = []
	const unreadable: UnreadableRequest[] = []
	for (const epochId of epochIds) {
		const read = epochReads.get(epochId)
		if (read === undefined) {
			unreadable.push({ epochId, side: "deposit" })
			unreadable.push({ epochId, side: "redeem" })
			continue
		}

		if (read.epoch.kind === "unreadable" || read.epoch.value === null) {
			if (read.epoch.kind === "value") {
				console.error(
					`epoch ${epochId} has no Epoch entry though current_epoch() reports ${currentEpoch.value}`,
				)
			}
			unreadable.push({ epochId, side: "deposit" })
			unreadable.push({ epochId, side: "redeem" })
			continue
		}
		const epoch = read.epoch.value

		const deposit = classifyRequest(read.deposit, "deposit", epochId, epoch)
		const redeem = classifyRequest(read.redeem, "redeem", epochId, epoch)
		for (const classified of [deposit, redeem]) {
			if (classified.kind === "present") requests.push(classified.request)
			else if (classified.kind === "unreadable")
				unreadable.push(classified.request)
		}
	}

	return { status: "loaded", requests, unreadable }
}

export function useInvestorRequests(): { requests: InvestorRequestsRead } {
	const { address } = useWallet()
	const { data, isError } = useQuery({
		queryKey: investorRequestsKey(address),
		queryFn:
			address === undefined ? skipToken : () => fetchInvestorRequests(address),
		staleTime: 30_000,
	})

	if (address === undefined) return { requests: { status: "disconnected" } }
	if (data !== undefined) return { requests: data }
	if (isError) return { requests: { status: "unreadable" } }
	return { requests: { status: "checking" } }
}
