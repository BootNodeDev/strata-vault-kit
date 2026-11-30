//! Proves the feed against the kit's real vault and oracle, not stubs.

extern crate std;

use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger as _},
    Address, BytesN, Env, IntoVal, String, Symbol,
};

use async_vault::{AsyncVault, VaultRoles};
use nav_oracle::{NavInput, NavOracleContract, NavOracleContractClient, OracleConfig, MIN_ANSWER};

use sep40::{Asset, PriceData};
use strata_bindings::PRICE_SCALE;

use super::PRICE;
use crate::{FeedChange, Sep40Feed, Sep40FeedClient};

fn reads_the_vault_view<T: strata_bindings::VaultView>() {}
fn reads_the_oracle_feed<T: strata_bindings::OracleFeed>() {}

/// A real kit vault, wired to a real NAV oracle, with fresh addresses for
/// every role.
struct KitVault<'a> {
    asset: Address,
    share: Address,
    oracle: NavOracleContractClient<'a>,
    attester: Address,
    vault: Address,
    governance: Address,
}

fn kit_vault(e: &Env) -> KitVault<'_> {
    let asset = e
        .register_stellar_asset_contract_v2(Address::generate(e))
        .address();
    let share = e
        .register_stellar_asset_contract_v2(Address::generate(e))
        .address();

    let admin = Address::generate(e);
    let attester = Address::generate(e);
    let guardian = Address::generate(e);
    let oracle = NavOracleContractClient::new(
        e,
        &e.register(
            NavOracleContract,
            (
                admin,
                attester.clone(),
                guardian,
                OracleConfig {
                    freshness_duration: 3_600,
                    cooldown_secs: 1,
                    max_up_bps: 10_000,
                    max_down_bps: 10_000,
                    min_answer: MIN_ANSWER,
                    max_answer: 1_000 * PRICE_SCALE,
                },
            ),
        ),
    );

    let roles = VaultRoles {
        governance: Address::generate(e),
        manager: Address::generate(e),
        treasury: Address::generate(e),
        guardian: Address::generate(e),
        compliance: Address::generate(e),
        attester: Address::generate(e),
    };
    let governance = roles.governance.clone();
    let vault = e.register(
        AsyncVault,
        (asset.clone(), share.clone(), oracle.address.clone(), roles),
    );

    KitVault {
        asset,
        share,
        oracle,
        attester,
        vault,
        governance,
    }
}

#[test]
fn the_feed_quotes_a_kit_vault_through_its_oracle() {
    reads_the_vault_view::<AsyncVault>();
    reads_the_oracle_feed::<NavOracleContract>();

    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(10_000);

    let KitVault {
        asset,
        share,
        oracle,
        attester,
        vault,
        ..
    } = kit_vault(&e);

    let feed = Sep40FeedClient::new(&e, &e.register(Sep40Feed, (vault,)));
    let share_asset = Asset::Stellar(share);

    assert_eq!(feed.lastprice(&share_asset), None);

    oracle.attest(
        &NavInput {
            nav_per_share: 105 * PRICE_SCALE / 100,
            expires_at: u64::MAX,
            proof_hash: BytesN::from_array(&e, &[7; 32]),
            proof_uri: String::from_str(&e, ""),
        },
        &attester,
    );

    assert_eq!(
        feed.lastprice(&share_asset),
        Some(PriceData {
            price: PRICE,
            timestamp: 10_000,
        })
    );
    assert_eq!(feed.resolution(), 3_600);
    assert_eq!(feed.base(), Asset::Stellar(asset));
}

#[test]
fn a_shorter_freshness_window_keeps_the_standing_reports_price() {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(10_000);

    let KitVault {
        share,
        oracle,
        attester,
        vault,
        ..
    } = kit_vault(&e);

    let feed = Sep40FeedClient::new(&e, &e.register(Sep40Feed, (vault.clone(),)));
    let share_asset = Asset::Stellar(share);

    oracle.bind_vault(&vault);
    oracle.finish_setup();
    oracle.attest(
        &NavInput {
            nav_per_share: 105 * PRICE_SCALE / 100,
            expires_at: u64::MAX,
            proof_hash: BytesN::from_array(&e, &[7; 32]),
            proof_uri: String::from_str(&e, ""),
        },
        &attester,
    );

    oracle.set_config(&OracleConfig {
        freshness_duration: 600,
        ..oracle.config()
    });

    let report = oracle.latest();
    let past_the_shorter_window = report.accepted_at + oracle.config().freshness_duration;
    assert!(past_the_shorter_window < report.expires_at);
    e.ledger().set_timestamp(past_the_shorter_window);

    assert_eq!(
        feed.price(&share_asset, &past_the_shorter_window),
        Some(PriceData {
            price: PRICE,
            timestamp: report.accepted_at,
        })
    );
}

#[test]
fn the_quote_ends_when_the_report_expires() {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(10_000);

    let KitVault {
        share,
        oracle,
        attester,
        vault,
        ..
    } = kit_vault(&e);

    let feed = Sep40FeedClient::new(&e, &e.register(Sep40Feed, (vault,)));
    let share_asset = Asset::Stellar(share);

    oracle.attest(
        &NavInput {
            nav_per_share: 105 * PRICE_SCALE / 100,
            expires_at: u64::MAX,
            proof_hash: BytesN::from_array(&e, &[7; 32]),
            proof_uri: String::from_str(&e, ""),
        },
        &attester,
    );

    let quote = Some(PriceData {
        price: PRICE,
        timestamp: 10_000,
    });
    let expires_at = oracle.latest().expires_at;
    e.ledger().set_timestamp(expires_at);
    assert_eq!(feed.price(&share_asset, &expires_at), quote);
    assert_eq!(feed.lastprice(&share_asset), quote);

    let expired = expires_at + 1;
    e.ledger().set_timestamp(expired);
    assert_eq!(feed.price(&share_asset, &expired), None);
    assert_eq!(feed.lastprice(&share_asset), None);
}

#[test]
fn an_upgrade_is_signed_by_the_kit_vaults_governance() {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(10_000);

    let KitVault {
        vault, governance, ..
    } = kit_vault(&e);

    let feed = Sep40FeedClient::new(&e, &e.register(Sep40Feed, (vault,)));
    let change = FeedChange::Upgrade(BytesN::from_array(&e, &[7; 32]));

    feed.propose_change(&change);

    assert_eq!(
        e.auths(),
        std::vec![(
            governance,
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    feed.address.clone(),
                    Symbol::new(&e, "propose_change"),
                    (change,).into_val(&e),
                )),
                sub_invocations: std::vec![],
            },
        )]
    );
}
