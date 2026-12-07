use soroban_sdk::{
    contracttype, panic_with_error, symbol_short, BytesN, Env, Map, String, Symbol, TryFromVal, Val,
};

use crate::OracleError;

/// The three-state feed health.
//
// - `Valid`:  the NAV is not paused AND now ≤ expires_at AND min_answer ≤
//             nav_per_share ≤ max_answer.
// - `Stale`:  the NAV is not paused but past heartbeat/expires_at (or no
//             record yet). Value untrusted.
// - `Paused`: the guardian or the admin paused the NAV; only the admin lifts
//             it. Value ignored entirely.
//
// On `Stale` or `Paused` the vault refuses a new deposit request and prices
// no epoch; a redemption request, a cancellation and a claim already owed
// stay open.
pub use strata_bindings::OracleState;

pub const ATTESTER_ROLE: Symbol = symbol_short!("attester");

/// Pauses the NAV in an emergency. Cannot unpause it.
pub const GUARDIAN_ROLE: Symbol = symbol_short!("guardian");

/// What the attester submits. The proof is anchored, never verified: the hash
/// commits to the evidence behind the price, and the URI says where to find it.
#[contracttype]
#[derive(Clone)]
pub struct NavInput {
    pub nav_per_share: i128,
    /// The reporter's own expiry. The contract keeps the earlier of this and
    /// its freshness window.
    pub expires_at: u64,
    pub proof_hash: BytesN<32>,
    /// Where the evidence can be read. Empty when the hash alone is published.
    pub proof_uri: String,
}

/// What the contract stores and serves.
#[contracttype]
#[derive(Clone)]
pub struct NavReport {
    pub nav_per_share: i128,
    /// The reporter's expiry, capped at `accepted_at` plus `freshness_duration`.
    pub expires_at: u64,
    /// Ledger time the contract accepted the report.
    pub accepted_at: u64,
    pub proof_hash: BytesN<32>,
    pub proof_uri: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfig {
    pub freshness_duration: u64, // before nav is considered stale
    pub cooldown_secs: u64,      // before new record is admitted
    /// Upward move allowed per attestation. Always set, never zero.
    pub max_up_bps: u32,
    /// Downward move allowed per attestation, 1 to 10,000. At 10,000 a loss of
    /// any size lands in one attestation and `min_answer` is the only floor.
    pub max_down_bps: u32,
    /// The lowest valid price, at 14 decimals; at least `MIN_ANSWER`.
    pub min_answer: i128,
    pub max_answer: i128,
}

/// What `clear_latest` keeps of the report it removes, so the next report
/// after setup waits from the clear: the cooldown within the caps of its
/// price, the governance delay otherwise.
#[contracttype]
#[derive(Clone)]
pub struct ClearedReport {
    /// `None` when the removed entry held no price this version can read.
    pub nav_per_share: Option<i128>,
    pub cleared_at: u64,
}

#[contracttype]
pub(crate) enum DataKey {
    Config,
    Latest,
    NavPaused,
    Cleared,
}

pub(crate) fn set_config(e: &Env, config: &OracleConfig) {
    strata_storage::set_instance(e, &DataKey::Config, config);
}

pub(crate) fn get_config(e: &Env) -> OracleConfig {
    strata_storage::get_instance(e, &DataKey::Config)
        .unwrap_or_else(|| panic_with_error!(e, OracleError::NotInitialized))
}

pub(crate) fn set_nav_paused(e: &Env, paused: bool) {
    strata_storage::set_instance(e, &DataKey::NavPaused, &paused);
}

pub(crate) fn nav_paused(e: &Env) -> bool {
    strata_storage::get_instance(e, &DataKey::NavPaused).unwrap_or(false)
}

pub(crate) fn set_latest(e: &Env, report: &NavReport) {
    strata_storage::set_persistent(e, &DataKey::Latest, report);
}

pub(crate) fn clear_latest(e: &Env) {
    e.storage().persistent().remove(&DataKey::Latest);
}

pub(crate) fn get_latest(e: &Env) -> Option<NavReport> {
    strata_storage::get_persistent(e, &DataKey::Latest)
}

/// The stored report as a raw value, so an entry of any shape can be read.
pub(crate) fn latest_entry(e: &Env) -> Option<Val> {
    e.storage().persistent().get(&DataKey::Latest)
}

/// The entry's `nav_per_share`, read by field name without decoding the whole
/// report, so a report of an earlier shape still yields its price.
pub(crate) fn price_field(e: &Env, entry: &Val) -> Option<i128> {
    Map::<Symbol, i128>::try_from_val(e, entry)
        .ok()?
        .try_get(Symbol::new(e, "nav_per_share"))
        .ok()
        .flatten()
}

pub(crate) fn set_cleared(e: &Env, cleared: &ClearedReport) {
    strata_storage::set_persistent(e, &DataKey::Cleared, cleared);
}

pub(crate) fn get_cleared(e: &Env) -> Option<ClearedReport> {
    strata_storage::get_persistent(e, &DataKey::Cleared)
}

pub(crate) fn remove_cleared(e: &Env) {
    e.storage().persistent().remove(&DataKey::Cleared);
}
