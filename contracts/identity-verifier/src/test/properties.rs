//! The verifier's answers after any sequence of identity-stack changes, against the rule.

extern crate std;

use std::{
    collections::{BTreeMap, BTreeSet},
    vec,
    vec::Vec,
};

use claim_issuer::{ClaimIssuerContractClient, ClaimIssuerContractError};
use ed25519_dalek::SigningKey;
use identity_registry::IdentityRegistryError;
use investor_identity::InvestorIdentityClient;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, Bytes, Error, Vec as SorobanVec,
};
use stellar_tokens::rwa::{
    identity_verification::{
        claim_issuer::{encode_claim_data_expiration, ClaimIssuerError},
        claim_topics_and_issuers::ClaimTopicsAndIssuersError,
        identity_claims::{generate_claim_id, ClaimsError, IdentityClaimsClient},
        identity_registry_storage::IRSError,
    },
    RWAError,
};

use super::{deploy, unbound, CallResult, Fixture, Provider, KYC};
use crate::VerifierError;

const TOPICS: [u32; 3] = [KYC, 2, 3];
const ISSUERS: usize = 3;
const KEYS: usize = 2;
const WALLETS: usize = 2;

#[derive(Clone, Debug)]
enum Op {
    AddTopic(u32),
    RemoveTopic(u32),
    AddIssuer(usize, u8),
    RemoveIssuer(usize),
    UpdateIssuer(usize, u8),
    AllowKey {
        issuer: usize,
        key: usize,
        topic: u32,
    },
    RemoveKey {
        issuer: usize,
        key: usize,
        topic: u32,
    },
    Issue {
        wallet: usize,
        issuer: usize,
        topic: u32,
        key: usize,
        /// Seconds before now the claim is dated; negative dates it ahead.
        age: i64,
        life: u64,
    },
    Revoke {
        wallet: usize,
        issuer: usize,
        topic: u32,
    },
    Invalidate {
        wallet: usize,
        issuer: usize,
        topic: u32,
    },
    RemoveClaim {
        wallet: usize,
        issuer: usize,
        topic: u32,
    },
    Register {
        wallet: usize,
        identity: usize,
        by_compliance: bool,
    },
    Veto(usize),
    LiftVeto(usize),
    Wait(u64),
    /// To a stored claim's expiry, exactly or one second either side.
    WaitForExpiry {
        pick: usize,
        offset: i8,
    },
}

fn topic() -> impl Strategy<Value = u32> {
    proptest::sample::select(TOPICS.to_vec())
}

fn op() -> impl Strategy<Value = Op> {
    let issuer = 0..ISSUERS;
    let wallet = 0..WALLETS;
    let key = 0..KEYS;
    let age = prop_oneof![4 => 0i64..=30, 1 => -30i64..=-1];
    // Mostly the key the opening lets each issuer use.
    let issuer_and_key = (issuer.clone(), prop_oneof![4 => Just(0), 1 => 1..KEYS])
        .prop_map(|(issuer, shift)| (issuer, (issuer + shift) % KEYS));
    prop_oneof![
        2 => topic().prop_map(Op::AddTopic),
        3 => topic().prop_map(Op::RemoveTopic),
        1 => (issuer.clone(), 0u8..8).prop_map(|(i, topics)| Op::AddIssuer(i, topics)),
        1 => issuer.clone().prop_map(Op::RemoveIssuer),
        1 => (issuer.clone(), 0u8..8).prop_map(|(i, topics)| Op::UpdateIssuer(i, topics)),
        2 => (issuer.clone(), key.clone(), topic())
            .prop_map(|(issuer, key, topic)| Op::AllowKey { issuer, key, topic }),
        1 => (issuer.clone(), key, topic())
            .prop_map(|(issuer, key, topic)| Op::RemoveKey { issuer, key, topic }),
        6 => (wallet.clone(), issuer_and_key, topic(), age, 1u64..=600)
            .prop_map(|(wallet, (issuer, key), topic, age, life)| Op::Issue {
                wallet, issuer, topic, key, age, life,
            }),
        1 => (wallet.clone(), issuer.clone(), topic())
            .prop_map(|(wallet, issuer, topic)| Op::Revoke { wallet, issuer, topic }),
        1 => (wallet.clone(), issuer.clone(), topic())
            .prop_map(|(wallet, issuer, topic)| Op::Invalidate { wallet, issuer, topic }),
        1 => (wallet.clone(), issuer, topic())
            .prop_map(|(wallet, issuer, topic)| Op::RemoveClaim { wallet, issuer, topic }),
        3 => (wallet.clone(), prop_oneof![2 => Just(0), 1 => 1..WALLETS], any::<bool>())
            .prop_map(|(wallet, shift, by_compliance)| Op::Register {
                wallet,
                identity: (wallet + shift) % WALLETS,
                by_compliance,
            }),
        1 => wallet.clone().prop_map(Op::Veto),
        2 => wallet.prop_map(Op::LiftVeto),
        2 => prop_oneof![0u64..=10, 0u64..=600].prop_map(Op::Wait),
        2 => (any::<usize>(), -1i8..=1)
            .prop_map(|(pick, offset)| Op::WaitForExpiry { pick, offset }),
    ]
}

/// Two topics and issuers, claims valid for `life` for every wallet, and the first wallet listed.
fn opening(life: u64) -> Vec<Op> {
    let mut ops = vec![
        Op::AddTopic(TOPICS[1]),
        Op::AddIssuer(1, 0b011),
        Op::AllowKey {
            issuer: 1,
            key: 1,
            topic: TOPICS[0],
        },
        Op::AllowKey {
            issuer: 1,
            key: 1,
            topic: TOPICS[1],
        },
    ];
    for wallet in 0..WALLETS {
        for (issuer, topic) in [(0, TOPICS[0]), (1, TOPICS[1])] {
            ops.push(Op::Issue {
                wallet,
                issuer,
                topic,
                key: issuer,
                age: 0,
                life,
            });
        }
    }
    ops.push(Op::Register {
        wallet: 0,
        identity: 0,
        by_compliance: true,
    });
    ops
}

/// The topics a bit set names, in a fixed order.
fn topics_of(set: u8) -> Vec<u32> {
    TOPICS
        .iter()
        .enumerate()
        .filter(|(bit, _)| set & (1 << bit) != 0)
        .map(|(_, topic)| *topic)
        .collect()
}

/// When a claim issued now is dated and when it expires.
fn claim_times(now: u64, age: i64, life: u64) -> (u64, u64) {
    let created = now.saturating_add_signed(-age);
    (created, created.max(now) + life)
}

/// `PROPTEST_CASES` when set, else `default`.
fn cases(default: u32) -> u32 {
    std::env::var("PROPTEST_CASES")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(default)
}

/// A call's outcome: success, or the contract error that refused it.
fn outcome<T>(result: CallResult<T>) -> Result<(), Error> {
    match result {
        Ok(Ok(_)) => Ok(()),
        Err(Ok(error)) => Err(error),
        Ok(Err(_)) => panic!("the call's result did not convert"),
        Err(Err(error)) => panic!("the call aborted: {error:?}"),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Answer {
    Yes,
    No,
    Failed,
}

#[derive(Clone, Debug)]
struct StoredClaim {
    created: u64,
    until: u64,
    key: usize,
    nonce: u32,
}

/// A claim's place at an issuer: issuer, wallet, topic.
type Slot = (usize, usize, u32);

/// What the rule needs to know about the stack.
#[derive(Clone, Debug, Default)]
struct Model {
    topics: Vec<u32>,
    topic_issuers: BTreeMap<u32, Vec<usize>>,
    issuer_topics: BTreeMap<usize, Vec<u32>>,
    /// The keys each issuer allows, by topic: issuer, key, topic.
    keys: BTreeSet<(usize, usize, u32)>,
    nonces: BTreeMap<Slot, u32>,
    cutoffs: BTreeMap<Slot, u64>,
    revoked: BTreeSet<(Slot, u64, u64)>,
    claims: BTreeMap<Slot, StoredClaim>,
    linked: [bool; WALLETS],
    vetoed: [bool; WALLETS],
}

impl Model {
    fn nonce(&self, slot: Slot) -> u32 {
        self.nonces.get(&slot).copied().unwrap_or(0)
    }

    /// `is_claim_valid`'s answer; `Err(None)` is a stale signature, a fault to the verifier.
    fn issuer_says(&self, slot: Slot, claim: &StoredClaim, now: u64) -> Result<(), Option<Error>> {
        let (issuer, _, topic) = slot;
        let refusal = if claim.created > now {
            Some(ClaimIssuerContractError::ClaimNotYetValid)
        } else if now >= claim.until {
            Some(ClaimIssuerContractError::ClaimExpired)
        } else if self.revoked.contains(&(slot, claim.created, claim.until)) {
            Some(ClaimIssuerContractError::ClaimRevoked)
        } else if self
            .cutoffs
            .get(&slot)
            .is_some_and(|cutoff| claim.created <= *cutoff)
        {
            Some(ClaimIssuerContractError::ClaimInvalidated)
        } else if !self.keys.contains(&(issuer, claim.key, topic)) {
            Some(ClaimIssuerContractError::KeyNotAllowed)
        } else {
            None
        };
        match refusal {
            Some(error) => Err(Some(error.into())),
            None if claim.nonce != self.nonce(slot) => Err(None),
            None => Ok(()),
        }
    }

    fn claim_answer(&self, slot: Slot, now: u64) -> Answer {
        match self.claims.get(&slot) {
            None => Answer::No,
            Some(claim) => match self.issuer_says(slot, claim, now) {
                Ok(()) => Answer::Yes,
                Err(Some(_)) => Answer::No,
                Err(None) => Answer::Failed,
            },
        }
    }

    fn topic_answer(&self, wallet: usize, topic: u32, now: u64) -> Answer {
        let issuers = &self.topic_issuers[&topic];
        let answers: Vec<Answer> = issuers
            .iter()
            .map(|issuer| self.claim_answer((*issuer, wallet, topic), now))
            .collect();
        if answers.contains(&Answer::Yes) {
            Answer::Yes
        } else if issuers.is_empty() || answers.contains(&Answer::Failed) {
            Answer::Failed
        } else {
            Answer::No
        }
    }

    /// The verifier's answer about a wallet's identity, link aside.
    fn claims_answer(&self, wallet: usize, now: u64) -> Result<(), Error> {
        let answers: Vec<Answer> = self
            .topics
            .iter()
            .map(|topic| self.topic_answer(wallet, *topic, now))
            .collect();
        if answers.contains(&Answer::No) {
            Err(RWAError::IdentityVerificationFailed.into())
        } else if self.topics.is_empty() || answers.contains(&Answer::Failed) {
            Err(VerifierError::Unavailable.into())
        } else {
            Ok(())
        }
    }

    fn verify_answer(&self, wallet: usize, now: u64) -> Result<(), Error> {
        if !self.linked[wallet] {
            return Err(IRSError::IdentityNotFound.into());
        }
        self.claims_answer(wallet, now)
    }

    /// The kit spec's rule for a wallet that verifies.
    fn verifies(&self, wallet: usize, now: u64) -> bool {
        self.linked[wallet]
            && !self.vetoed[wallet]
            && !self.topics.is_empty()
            && self.topics.iter().all(|topic| {
                self.topic_issuers[topic].iter().any(|issuer| {
                    let slot = (*issuer, wallet, *topic);
                    self.claims
                        .get(&slot)
                        .is_some_and(|claim| self.issuer_says(slot, claim, now).is_ok())
                })
            })
    }

    fn topics_exist(&self, topics: &[u32]) -> Result<(), Error> {
        if topics.is_empty() {
            return Err(ClaimTopicsAndIssuersError::ClaimTopicsSetCannotBeEmpty.into());
        }
        if topics.iter().any(|topic| !self.topics.contains(topic)) {
            return Err(ClaimTopicsAndIssuersError::ClaimTopicDoesNotExist.into());
        }
        Ok(())
    }

    fn trust(&mut self, issuer: usize, topics: &[u32]) {
        for topic in topics {
            self.topic_issuers.get_mut(topic).unwrap().push(issuer);
        }
        self.issuer_topics.insert(issuer, topics.to_vec());
    }

    fn distrust(&mut self, issuer: usize) {
        for topic in self.issuer_topics.remove(&issuer).unwrap_or_default() {
            self.topic_issuers
                .get_mut(&topic)
                .unwrap()
                .retain(|i| *i != issuer);
        }
    }

    /// The model after `op`, or the error the stack refuses it with.
    fn apply(&self, op: &Op, now: u64) -> Result<Model, Error> {
        let mut next = self.clone();
        match *op {
            Op::AddTopic(topic) => {
                if self.topics.contains(&topic) {
                    return Err(ClaimTopicsAndIssuersError::ClaimTopicAlreadyExists.into());
                }
                next.topics.push(topic);
                next.topic_issuers.insert(topic, Vec::new());
            }
            Op::RemoveTopic(topic) => {
                if !self.topics.contains(&topic) {
                    return Err(ClaimTopicsAndIssuersError::ClaimTopicDoesNotExist.into());
                }
                next.topics.retain(|t| *t != topic);
                next.topic_issuers.remove(&topic);
                for topics in next.issuer_topics.values_mut() {
                    topics.retain(|t| *t != topic);
                }
            }
            Op::AddIssuer(issuer, set) => {
                let topics = topics_of(set);
                self.topics_exist(&topics)?;
                if self.issuer_topics.contains_key(&issuer) {
                    return Err(ClaimTopicsAndIssuersError::IssuerAlreadyExists.into());
                }
                next.trust(issuer, &topics);
            }
            Op::RemoveIssuer(issuer) => {
                if !self.issuer_topics.contains_key(&issuer) {
                    return Err(ClaimTopicsAndIssuersError::IssuerDoesNotExist.into());
                }
                next.distrust(issuer);
            }
            Op::UpdateIssuer(issuer, set) => {
                let topics = topics_of(set);
                self.topics_exist(&topics)?;
                if !self.issuer_topics.contains_key(&issuer) {
                    return Err(ClaimTopicsAndIssuersError::IssuerDoesNotExist.into());
                }
                next.distrust(issuer);
                next.trust(issuer, &topics);
            }
            Op::AllowKey { issuer, key, topic } => {
                match self.issuer_topics.get(&issuer) {
                    None => return Err(ClaimTopicsAndIssuersError::IssuerDoesNotExist.into()),
                    Some(topics) if !topics.contains(&topic) => {
                        return Err(ClaimIssuerError::NotAllowed.into())
                    }
                    Some(_) => {}
                }
                if !next.keys.insert((issuer, key, topic)) {
                    return Err(ClaimIssuerError::KeyAlreadyAllowed.into());
                }
            }
            Op::RemoveKey { issuer, key, topic } => {
                if !next.keys.remove(&(issuer, key, topic)) {
                    return Err(ClaimIssuerError::KeyNotFound.into());
                }
            }
            Op::Issue {
                wallet,
                issuer,
                topic,
                key,
                age,
                life,
            } => {
                let slot = (issuer, wallet, topic);
                let (created, until) = claim_times(now, age, life);
                let claim = StoredClaim {
                    created,
                    until,
                    key,
                    nonce: self.nonce(slot),
                };
                if let Err(refusal) = self.issuer_says(slot, &claim, now) {
                    return Err(refusal.expect("a claim signed now carries the current nonce"));
                }
                next.claims.insert(slot, claim);
            }
            Op::Revoke {
                wallet,
                issuer,
                topic,
            } => {
                let slot = (issuer, wallet, topic);
                let (created, until) = self.revocation_target(slot, now);
                next.revoked.insert((slot, created, until));
            }
            Op::Invalidate {
                wallet,
                issuer,
                topic,
            } => {
                let slot = (issuer, wallet, topic);
                next.nonces.insert(slot, self.nonce(slot) + 1);
                next.cutoffs.insert(slot, now);
            }
            Op::RemoveClaim {
                wallet,
                issuer,
                topic,
            } => {
                if next.claims.remove(&(issuer, wallet, topic)).is_none() {
                    return Err(ClaimsError::ClaimNotFound.into());
                }
            }
            Op::Register {
                wallet, identity, ..
            } => {
                if self.vetoed[wallet] {
                    return Err(IdentityRegistryError::Vetoed.into());
                }
                if self.linked[wallet] {
                    return Err(IdentityRegistryError::AlreadyRegistered.into());
                }
                if identity != wallet {
                    return Err(IdentityRegistryError::NotIdentityOwner.into());
                }
                self.claims_answer(wallet, now)?;
                next.linked[wallet] = true;
            }
            Op::Veto(wallet) => {
                next.linked[wallet] = false;
                next.vetoed[wallet] = true;
            }
            Op::LiftVeto(wallet) => next.vetoed[wallet] = false,
            Op::Wait(_) | Op::WaitForExpiry { .. } => {}
        }
        Ok(next)
    }

    /// A stored claim's expiry moved by `offset`, if that moment is still ahead.
    fn expiry(&self, pick: usize, offset: i8, now: u64) -> Option<u64> {
        let ahead: Vec<u64> = self
            .claims
            .values()
            .filter_map(|claim| claim.until.checked_add_signed(offset.into()))
            .filter(|moment| *moment > now)
            .collect();
        ahead.get(pick % ahead.len().max(1)).copied()
    }

    /// The claim a revocation names: the stored one, or else one issued now for a minute.
    fn revocation_target(&self, slot: Slot, now: u64) -> (u64, u64) {
        self.claims
            .get(&slot)
            .map_or((now, now + 60), |claim| (claim.created, claim.until))
    }
}

struct Run<'a> {
    f: Fixture<'a>,
    issuers: Vec<Address>,
    keys: Vec<SigningKey>,
    wallets: Vec<Address>,
    identities: Vec<Address>,
    compliance: Address,
    model: Model,
}

impl Run<'_> {
    /// The fixture's open stack, two more kit issuers, and two wallets with their own identities.
    fn new() -> Self {
        let f = unbound();
        let mut issuers = vec![f.kyc.issuer.clone()];
        issuers
            .extend((1..ISSUERS).map(|_| deploy(&f.e, &f.issuer_wasm, (Address::generate(&f.e),))));
        let keys = vec![f.kyc.key.clone(), SigningKey::from_bytes(&[9; 32])];
        let identity_wasm = f.registry.identity_wasm();
        let wallets: Vec<Address> = (0..WALLETS).map(|_| Address::generate(&f.e)).collect();
        let identities = wallets
            .iter()
            .map(|wallet| deploy(&f.e, &identity_wasm, (wallet.clone(),)))
            .collect();
        let compliance = f.registry.compliance();
        let mut model = Model {
            topics: vec![KYC],
            ..Model::default()
        };
        model.topic_issuers.insert(KYC, Vec::new());
        model.trust(0, &[KYC]);
        model.keys.insert((0, 0, KYC));
        Run {
            f,
            issuers,
            keys,
            wallets,
            identities,
            compliance,
            model,
        }
    }

    fn now(&self) -> u64 {
        self.f.e.ledger().timestamp()
    }

    fn public_key(&self, key: usize) -> Bytes {
        Bytes::from_slice(&self.f.e, self.keys[key].verifying_key().as_bytes())
    }

    fn issuer(&self, issuer: usize) -> ClaimIssuerContractClient<'_> {
        ClaimIssuerContractClient::new(&self.f.e, &self.issuers[issuer])
    }

    fn call(&self, op: &Op) -> Result<(), Error> {
        let e = &self.f.e;
        let admin = &self.f.admin;
        let topics = &self.f.topics;
        let topic_list = |set: u8| SorobanVec::from_slice(e, &topics_of(set));
        match *op {
            Op::AddTopic(topic) => outcome(topics.try_add_claim_topic(&topic, admin)),
            Op::RemoveTopic(topic) => outcome(topics.try_remove_claim_topic(&topic, admin)),
            Op::AddIssuer(issuer, set) => outcome(topics.try_add_trusted_issuer(
                &self.issuers[issuer],
                &topic_list(set),
                admin,
            )),
            Op::RemoveIssuer(issuer) => {
                outcome(topics.try_remove_trusted_issuer(&self.issuers[issuer], admin))
            }
            Op::UpdateIssuer(issuer, set) => outcome(topics.try_update_issuer_claim_topics(
                &self.issuers[issuer],
                &topic_list(set),
                admin,
            )),
            Op::AllowKey { issuer, key, topic } => outcome(self.issuer(issuer).try_allow_key(
                &self.public_key(key),
                &topics.address,
                &topic,
            )),
            Op::RemoveKey { issuer, key, topic } => outcome(self.issuer(issuer).try_remove_key(
                &self.public_key(key),
                &topics.address,
                &topic,
            )),
            Op::Issue {
                wallet,
                issuer,
                topic,
                key,
                age,
                life,
            } => {
                let now = self.now();
                let provider = Provider {
                    issuer: self.issuers[issuer].clone(),
                    key: self.keys[key].clone(),
                };
                let identity = &self.identities[wallet];
                let (created, until) = claim_times(now, age, life);
                let claim = provider.claim_dated(e, identity, topic, created, until);
                outcome(IdentityClaimsClient::new(e, identity).try_add_claim(
                    &claim.topic,
                    &claim.scheme,
                    &claim.issuer,
                    &claim.signature,
                    &claim.data,
                    &claim.uri,
                ))
            }
            Op::Revoke {
                wallet,
                issuer,
                topic,
            } => {
                let (created, until) = self
                    .model
                    .revocation_target((issuer, wallet, topic), self.now());
                // The payload `Provider` signs, so a stored claim is matched.
                let data =
                    encode_claim_data_expiration(e, created, until, &Bytes::from_slice(e, b"ok"));
                outcome(self.issuer(issuer).try_revoke_claim(
                    &self.identities[wallet],
                    &topic,
                    &data,
                ))
            }
            Op::Invalidate {
                wallet,
                issuer,
                topic,
            } => outcome(
                self.issuer(issuer)
                    .try_invalidate_claims(&self.identities[wallet], &topic),
            ),
            Op::RemoveClaim {
                wallet,
                issuer,
                topic,
            } => outcome(
                InvestorIdentityClient::new(e, &self.identities[wallet])
                    .try_remove_claim(&generate_claim_id(e, &self.issuers[issuer], topic)),
            ),
            Op::Register {
                wallet,
                identity,
                by_compliance: false,
            } => outcome(
                self.f
                    .registry
                    .try_attach(&self.wallets[wallet], &self.identities[identity]),
            ),
            Op::Register {
                wallet,
                identity,
                by_compliance: true,
            } => outcome(self.f.registry.try_add_identity(
                &self.wallets[wallet],
                &self.identities[identity],
                &SorobanVec::new(e),
                &self.compliance,
            )),
            Op::Veto(wallet) => outcome(
                self.f
                    .registry
                    .try_remove_identity(&self.wallets[wallet], &self.compliance),
            ),
            Op::LiftVeto(wallet) => outcome(
                self.f
                    .registry
                    .try_lift_veto(&self.wallets[wallet], &self.compliance),
            ),
            Op::Wait(secs) => {
                self.wait(secs);
                Ok(())
            }
            Op::WaitForExpiry { pick, offset } => {
                if let Some(target) = self.model.expiry(pick, offset, self.now()) {
                    self.wait(target - self.now());
                }
                Ok(())
            }
        }
    }

    fn wait(&self, secs: u64) {
        self.f.e.ledger().with_mut(|l| {
            l.timestamp += secs;
            l.sequence_number += (secs / 5) as u32;
        });
    }

    fn step(&mut self, op: &Op) -> Result<(), TestCaseError> {
        let expected = self.model.apply(op, self.now());
        let result = self.call(op);
        prop_assert_eq!(&result, &expected.as_ref().map(|_| ()).map_err(|e| *e));
        if let Ok(next) = expected {
            self.model = next;
        }
        self.every_wallet_gets_the_rules_answer()
    }

    fn every_wallet_gets_the_rules_answer(&self) -> Result<(), TestCaseError> {
        let now = self.now();
        for wallet in 0..WALLETS {
            let answer = outcome(self.f.verify(&self.wallets[wallet]));
            prop_assert_eq!(answer.is_ok(), self.model.verifies(wallet, now));
            prop_assert_eq!(answer, self.model.verify_answer(wallet, now));
            // An unlisted wallet's claims, which `verify` does not reach.
            if !self.model.linked[wallet] {
                prop_assert_eq!(
                    outcome(self.f.check_claims(&self.identities[wallet])),
                    self.model.claims_answer(wallet, now)
                );
            }
            prop_assert_eq!(
                self.f.registry.is_vetoed(&self.wallets[wallet]),
                self.model.vetoed[wallet]
            );
        }
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(cases(16)))]

    /// Any order of listings, vetoes, topic, issuer and key changes, claims, and time.
    #[test]
    fn a_wallet_verifies_exactly_when_the_rule_says(
        life in 60u64..=900,
        ops in proptest::collection::vec(op(), 1..40),
    ) {
        let mut run = Run::new();
        for op in opening(life).iter().chain(&ops) {
            run.step(op)?;
        }
    }
}
