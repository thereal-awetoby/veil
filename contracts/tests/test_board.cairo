use contracts::interfaces::{
    IOfferBoardDispatcher, IOfferBoardDispatcherTrait, IOfferBoardSafeDispatcher,
    IOfferBoardSafeDispatcherTrait,
};
use contracts::offer_board::Offer;
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_caller_address,
    stop_cheat_caller_address,
};
use starknet::ContractAddress;
use super::utils::{
    EXPIRY, Setup, alice, approve, assert_error, balance, bob, deploy, e18, give_xstrk, mint_py,
    mint_strk, sy_deposit, warp,
};

/// 0.96 STRK per PT.
const PRICE: u256 = 960000000000000000;

#[derive(Copy, Drop)]
struct Board {
    s: Setup,
    board: ContractAddress,
}

/// Alice splits 100 xSTRK and lists 40 PT at 0.96 STRK.
fn listed() -> Board {
    let s = deploy();
    let mut args = array![];
    s.pt.serialize(ref args);
    let (board, _) = declare("OfferBoard").unwrap().contract_class().deploy(@args).unwrap();

    let shares = give_xstrk(s, alice(), e18(100));
    sy_deposit(s, alice(), s.vault, shares);
    mint_py(s, alice(), e18(100));
    approve(s.pt, alice(), board, e18(40));
    start_cheat_caller_address(board, alice());
    let id = IOfferBoardDispatcher { contract_address: board }.list(e18(40), PRICE);
    stop_cheat_caller_address(board);
    assert_eq!(id, 0);
    Board { s, board }
}

fn bob_with_strk(b: Board, amount: u256) {
    mint_strk(b.s, bob(), amount);
    approve(b.s.strk, bob(), b.board, amount);
}

#[test]
fn list_escrows_pt() {
    let b = listed();
    let board = IOfferBoardDispatcher { contract_address: b.board };
    assert_eq!(balance(b.s.pt, b.board), e18(40));
    assert_eq!(balance(b.s.pt, alice()), e18(60));
    assert_eq!(board.offer_count(), 1);
    assert_eq!(board.offer(0), Offer { maker: alice(), pt_left: e18(40), price: PRICE });
    assert_eq!(board.offers(0, 10).len(), 1);
    assert_eq!(board.strk(), b.s.strk);
    assert_eq!(board.expiry(), EXPIRY);
}

#[test]
fn fill_pays_the_maker_in_strk() {
    let b = listed();
    bob_with_strk(b, e18(10));
    start_cheat_caller_address(b.board, bob());
    let paid = IOfferBoardDispatcher { contract_address: b.board }.fill(0, e18(10), e18(10));
    stop_cheat_caller_address(b.board);
    assert_eq!(paid, 9600000000000000000);
    assert_eq!(balance(b.s.pt, bob()), e18(10));
    assert_eq!(balance(b.s.strk, alice()), paid);
    assert_eq!(balance(b.s.strk, bob()), e18(10) - paid);
    let offer = IOfferBoardDispatcher { contract_address: b.board }.offer(0);
    assert_eq!(offer.pt_left, e18(30));
}

#[test]
fn partial_fills_round_up_for_the_maker() {
    let b = listed();
    bob_with_strk(b, e18(1));
    start_cheat_caller_address(b.board, bob());
    // 1 wei of PT at 0.96 costs 1 wei of STRK, not 0.
    let paid = IOfferBoardDispatcher { contract_address: b.board }.fill(0, 1, 1);
    stop_cheat_caller_address(b.board);
    assert_eq!(paid, 1);
}

#[test]
#[feature("safe_dispatcher")]
fn fill_respects_max_in() {
    let b = listed();
    bob_with_strk(b, e18(10));
    start_cheat_caller_address(b.board, bob());
    let result = IOfferBoardSafeDispatcher { contract_address: b.board }
        .fill(0, e18(10), 9500000000000000000);
    stop_cheat_caller_address(b.board);
    assert_error(result, 'Board: slippage');
}

#[test]
#[feature("safe_dispatcher")]
fn fill_cannot_take_more_than_listed() {
    let b = listed();
    bob_with_strk(b, e18(50));
    start_cheat_caller_address(b.board, bob());
    let result = IOfferBoardSafeDispatcher { contract_address: b.board }
        .fill(0, e18(41), e18(50));
    stop_cheat_caller_address(b.board);
    assert_error(result, 'Board: not enough PT left');
}

#[test]
#[feature("safe_dispatcher")]
fn only_the_maker_cancels() {
    let b = listed();
    start_cheat_caller_address(b.board, bob());
    let result = IOfferBoardSafeDispatcher { contract_address: b.board }.cancel(0);
    stop_cheat_caller_address(b.board);
    assert_error(result, 'Board: not your offer');

    start_cheat_caller_address(b.board, alice());
    let returned = IOfferBoardDispatcher { contract_address: b.board }.cancel(0);
    let again = IOfferBoardSafeDispatcher { contract_address: b.board }.cancel(0);
    stop_cheat_caller_address(b.board);
    assert_eq!(returned, e18(40));
    assert_eq!(balance(b.s.pt, alice()), e18(100));
    assert_error(again, 'Board: nothing left');
}

#[test]
#[feature("safe_dispatcher")]
fn price_must_be_a_discount() {
    let b = listed();
    approve(b.s.pt, alice(), b.board, e18(1));
    start_cheat_caller_address(b.board, alice());
    let result = IOfferBoardSafeDispatcher { contract_address: b.board }.list(e18(1), e18(1));
    stop_cheat_caller_address(b.board);
    assert_error(result, 'Board: price out of range');
}

#[test]
#[feature("safe_dispatcher")]
fn closes_at_maturity_but_cancel_still_works() {
    let b = listed();
    bob_with_strk(b, e18(10));
    warp(EXPIRY);
    start_cheat_caller_address(b.board, bob());
    let result = IOfferBoardSafeDispatcher { contract_address: b.board }.fill(0, e18(1), e18(1));
    stop_cheat_caller_address(b.board);
    assert_error(result, 'Board: matured');

    start_cheat_caller_address(b.board, alice());
    let returned = IOfferBoardDispatcher { contract_address: b.board }.cancel(0);
    stop_cheat_caller_address(b.board);
    assert_eq!(returned, e18(40));
}
