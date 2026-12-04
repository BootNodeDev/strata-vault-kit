import {
	AMOUNT_DECIMALS,
	type Amount,
	type ContractError,
	formatExact,
	type SubmitFailure,
} from "@stellar-scaffold/app-lib"
import {
	type ArchiveRestore,
	type TransactionFailure,
	type TransactionStatus,
} from "../../../hooks/useContractTransaction"
import { type Content, type Copy, type StatusCopy } from "./types"

export const GENERIC_REFUSAL =
	"The vault refused this request. Try again, and contact support if it keeps happening."

const NETWORK_REASONS: Record<Exclude<SubmitFailure, "unknown">, string> = {
	expired: "The transaction expired before it was submitted.",
	"sequence-consumed":
		"The account moved on; this transaction is no longer valid.",
	"bad-auth": "The signatures do not match the account's threshold.",
	fee: "The account cannot pay the fee.",
	"fee-too-low": "The fee is below the network minimum. Propose it again.",
	"not-accepted": "The network did not accept it. Try again.",
}

const unknownOutcome = (followUp: string) => ({
	heading: "Something went wrong",
	body: `We could not confirm whether this reached the network. We don't yet know if it went through, so ${followUp}.`,
})

const contractErrorReason = (
	copy: Pick<StatusCopy, "reasons" | "fallback" | "fallbackFor">,
	{ code, name }: ContractError,
): string =>
	(name !== undefined && Object.hasOwn(copy.reasons, name)
		? copy.reasons[name]
		: undefined) ??
	copy.fallbackFor?.(code) ??
	copy.fallback

const describeFailure = (
	failure: TransactionFailure,
	copy: Pick<
		StatusCopy,
		"reasons" | "fallback" | "fallbackFor" | "followUp" | "refuser"
	>,
): Copy => {
	switch (failure.kind) {
		case "network":
			if (failure.reason === "unknown") return unknownOutcome(copy.followUp)
			return {
				heading: "The network rejected it",
				body: NETWORK_REASONS[failure.reason],
			}
		case "declined":
			return {
				heading: "You declined the request",
				body: "You chose not to sign, so nothing was sent. Try again when you're ready.",
			}
		case "unsigned":
			return {
				heading: "The wallet did not sign",
				body: "Nothing was sent. Try again when you're ready.",
			}
		case "cannot-authorize":
			return {
				heading: "This wallet cannot authorize",
				body: "This wallet cannot sign authorizations. Use Freighter, Hana or WalletConnect.",
			}
		case "contract-error":
			return {
				heading: `The ${copy.refuser} refused this request`,
				body: contractErrorReason(copy, failure),
			}
		case "interrupted":
			return {
				heading: "We couldn't reach the vault",
				body: "Nothing was requested from your wallet. Try again when you're ready.",
			}
		case "stale":
			return {
				heading: "The transaction went stale",
				body: "The account moved on since it was prepared, so nothing was sent. Try again.",
			}
		case "restore-failed":
			return {
				heading: "The archived data was not restored",
				body: "The restore did not go through, so nothing else was sent. Try again when you're ready.",
			}
		case "unknown":
			return failure.during === "restore"
				? {
						heading: "Something went wrong",
						body: "We could not confirm whether the restore of archived data reached the network. Your own transaction was not sent. You can try again: if the data is already restored, nothing needs restoring.",
					}
				: unknownOutcome(copy.followUp)
	}
}

// Stroops have 7 decimals, as token amounts do.
const formatXlm = (stroops: bigint): string =>
	`${formatExact(stroops as Amount, AMOUNT_DECIMALS)} XLM`

const restoreNote = (restore: ArchiveRestore): string =>
	restore.kind === "in-place"
		? "This transaction also restores archived data."
		: `Your wallet first asks you to approve a separate transaction that restores archived data, for an extra fee of about ${formatXlm(restore.fee)}. It may show a higher maximum fee. Then it asks you to approve this one.`

export const describeStatus = <TConfirmed extends object>(
	copy: StatusCopy<TConfirmed>,
	status: TransactionStatus<TConfirmed>,
): Content | undefined => {
	switch (status.status) {
		case "idle":
			return undefined
		case "preparing":
			return copy.preparing
		case "awaiting-signature":
			return status.restore === undefined
				? copy.awaitingSignature
				: {
						...copy.awaitingSignature,
						body: `${copy.awaitingSignature.body} ${restoreNote(status.restore)}`,
					}
		case "submitted":
			return { ...copy.submitted, hash: status.hash }
		case "shared":
			return copy.shared?.(status)
		case "confirmed":
			return { ...copy.confirmed(status), hash: status.hash }
		case "failed":
			return { ...describeFailure(status.failure, copy), hash: status.hash }
	}
}
