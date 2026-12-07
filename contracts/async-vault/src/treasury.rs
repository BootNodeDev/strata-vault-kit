use soroban_sdk::{panic_with_error, token::TokenClient, Address, Env};

use crate::error::VaultError;
use crate::event::{CustodianSet, Deployed, Funded};
use crate::guards;
use crate::keys::DataKey;
use crate::state;
use crate::wind_down;

pub(crate) fn set_custodian(e: &Env, custodian: &Address) {
    state::set_addr(e, &DataKey::Custodian, custodian);
    CustodianSet {
        custodian: custodian.clone(),
    }
    .publish(e);
}

pub(crate) fn held(e: &Env) -> i128 {
    let asset = state::get_addr(e, &DataKey::Asset);
    TokenClient::new(e, &asset).balance(&e.current_contract_address())
}

/// What the vault holds less escrow the investor can still cancel.
pub(crate) fn liquid_reserve(e: &Env) -> i128 {
    held(e) - state::cancellable_escrow(e)
}

/// What the vault holds that is not already owed: not to a priced exit, and not
/// to a wind-down round a holder has yet to collect.
pub(crate) fn free_reserve(e: &Env) -> i128 {
    (liquid_reserve(e) - state::committed(e) - wind_down::owed(e)).max(0)
}

/// How far the vault is short of paying priced redemptions, finalized
/// wind-down rounds and the escrow depositors can cancel. While this is
/// positive nothing may leave for the custodian.
pub(crate) fn uncovered(e: &Env) -> i128 {
    state::committed(e)
        .checked_add(wind_down::owed(e))
        .and_then(|liabilities| liabilities.checked_sub(liquid_reserve(e)))
        .unwrap_or_else(|| panic_with_error!(e, VaultError::AmountTooLarge))
        .max(0)
}

/// Capital in the vault and deployed to the custodian, less liabilities already
/// committed to priced exits. Used to evaluate headroom against the deposit cap.
pub(crate) fn deposited_capital(e: &Env) -> i128 {
    held(e)
        .checked_add(state::net_deployed(e))
        .unwrap_or_else(|| panic_with_error!(e, VaultError::AmountTooLarge))
        .checked_sub(state::committed(e))
        .unwrap_or_else(|| panic_with_error!(e, VaultError::AccountingMismatch))
}

pub(crate) fn deploy(e: &Env, assets: i128) -> i128 {
    guards::not_winding_down(e);
    guards::positive_amount(e, assets);
    let custodian = state::get_addr_opt(e, &DataKey::Custodian)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::CustodianNotSet));
    guards::within_free_reserve(e, assets);

    let net_deployed = state::net_deployed(e)
        .checked_add(assets)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::AmountTooLarge));
    state::set_net_deployed(e, net_deployed);

    let asset = state::get_addr(e, &DataKey::Asset);
    TokenClient::new(e, &asset).transfer(&e.current_contract_address(), &custodian, &assets);

    Deployed {
        custodian,
        assets,
        net_deployed,
    }
    .publish(e);

    net_deployed
}

pub(crate) fn fund(e: &Env, caller: &Address, assets: i128) -> i128 {
    caller.require_auth();
    guards::positive_amount(e, assets);

    let net_deployed = state::net_deployed(e)
        .checked_sub(assets)
        .unwrap_or_else(|| panic_with_error!(e, VaultError::AmountTooLarge));
    state::set_net_deployed(e, net_deployed);

    let asset = state::get_addr(e, &DataKey::Asset);
    TokenClient::new(e, &asset).transfer(caller, e.current_contract_address(), &assets);

    Funded {
        caller: caller.clone(),
        assets,
        net_deployed,
    }
    .publish(e);

    net_deployed
}
