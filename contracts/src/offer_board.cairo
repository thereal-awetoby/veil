/// PT offered at a fixed STRK price, for fixed-rate buyers without a pool.
///
/// The research plan's liquidity fallback: a yield buyer splits xSTRK, keeps the YT and lists
/// the PT below 1 STRK; a fixed-rate buyer pays STRK for it and holds it to maturity, when each
/// PT redeems for 1 STRK of xSTRK. Each offer fills at its own price, in part or in full.
/// Listing and filling close at maturity. Makers can cancel at any time.

use starknet::ContractAddress;

#[derive(Copy, Drop, Serde, starknet::Store, PartialEq, Debug)]
pub struct Offer {
    pub maker: ContractAddress,
    /// PT still for sale.
    pub pt_left: u256,
    /// STRK per PT, 18 decimals, below 1.
    pub price: u256,
}

#[starknet::contract]
pub mod OfferBoard {
    use contracts::interfaces::{
        IERC20Dispatcher, IERC20DispatcherTrait, IOfferBoard, IPTDispatcher, IPTDispatcherTrait,
        ISYDispatcher, ISYDispatcherTrait,
    };
    use contracts::math::ONE;
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address, get_contract_address};
    use super::Offer;

    #[storage]
    struct Storage {
        pt: ContractAddress,
        strk: ContractAddress,
        expiry: u64,
        offers: Map<u64, Offer>,
        offer_count: u64,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Listed: Listed,
        Filled: Filled,
        Cancelled: Cancelled,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Listed {
        #[key]
        pub id: u64,
        #[key]
        pub maker: ContractAddress,
        pub pt_amount: u256,
        pub price: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Filled {
        #[key]
        pub id: u64,
        pub taker: ContractAddress,
        pub pt_amount: u256,
        pub strk_paid: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Cancelled {
        #[key]
        pub id: u64,
        pub pt_returned: u256,
    }

    #[constructor]
    fn constructor(ref self: ContractState, pt: ContractAddress) {
        let pt_token = IPTDispatcher { contract_address: pt };
        self.pt.write(pt);
        self.expiry.write(pt_token.expiry());
        self.strk.write(ISYDispatcher { contract_address: pt_token.sy() }.asset());
    }

    #[abi(embed_v0)]
    impl OfferBoardImpl of IOfferBoard<ContractState> {
        fn list(ref self: ContractState, pt_amount: u256, price: u256) -> u64 {
            assert(get_block_timestamp() < self.expiry.read(), 'Board: matured');
            assert(pt_amount > 0, 'Board: zero amount');
            assert(price > 0 && price < ONE, 'Board: price out of range');
            let maker = get_caller_address();
            let ok = IERC20Dispatcher { contract_address: self.pt.read() }
                .transfer_from(maker, get_contract_address(), pt_amount);
            assert(ok, 'Board: transfer failed');

            let id = self.offer_count.read();
            self.offers.write(id, Offer { maker, pt_left: pt_amount, price });
            self.offer_count.write(id + 1);
            self.emit(Listed { id, maker, pt_amount, price });
            id
        }

        fn fill(ref self: ContractState, id: u64, pt_amount: u256, max_strk_in: u256) -> u256 {
            assert(get_block_timestamp() < self.expiry.read(), 'Board: matured');
            assert(id < self.offer_count.read(), 'Board: no such offer');
            assert(pt_amount > 0, 'Board: zero amount');
            let offer = self.offers.read(id);
            assert(pt_amount <= offer.pt_left, 'Board: not enough PT left');
            // Rounded up, so partial fills never underpay the maker.
            let cost = (pt_amount * offer.price + ONE - 1) / ONE;
            assert(cost <= max_strk_in, 'Board: slippage');

            self
                .offers
                .write(
                    id,
                    Offer { maker: offer.maker, pt_left: offer.pt_left - pt_amount, price: offer.price },
                );
            let taker = get_caller_address();
            let paid = IERC20Dispatcher { contract_address: self.strk.read() }
                .transfer_from(taker, offer.maker, cost);
            assert(paid, 'Board: transfer failed');
            let sent = IERC20Dispatcher { contract_address: self.pt.read() }.transfer(taker, pt_amount);
            assert(sent, 'Board: transfer failed');
            self.emit(Filled { id, taker, pt_amount, strk_paid: cost });
            cost
        }

        fn cancel(ref self: ContractState, id: u64) -> u256 {
            assert(id < self.offer_count.read(), 'Board: no such offer');
            let offer = self.offers.read(id);
            assert(get_caller_address() == offer.maker, 'Board: not your offer');
            assert(offer.pt_left > 0, 'Board: nothing left');
            self.offers.write(id, Offer { maker: offer.maker, pt_left: 0, price: offer.price });
            let ok = IERC20Dispatcher { contract_address: self.pt.read() }
                .transfer(offer.maker, offer.pt_left);
            assert(ok, 'Board: transfer failed');
            self.emit(Cancelled { id, pt_returned: offer.pt_left });
            offer.pt_left
        }

        fn offer(self: @ContractState, id: u64) -> Offer {
            self.offers.read(id)
        }

        fn offer_count(self: @ContractState) -> u64 {
            self.offer_count.read()
        }

        fn offers(self: @ContractState, start: u64, end: u64) -> Array<Offer> {
            let count = self.offer_count.read();
            let stop = if end < count {
                end
            } else {
                count
            };
            let mut list = array![];
            let mut i = start;
            while i < stop {
                list.append(self.offers.read(i));
                i += 1;
            }
            list
        }

        fn pt(self: @ContractState) -> ContractAddress {
            self.pt.read()
        }

        fn strk(self: @ContractState) -> ContractAddress {
            self.strk.read()
        }

        fn expiry(self: @ContractState) -> u64 {
            self.expiry.read()
        }
    }
}
