/// Principal token. Redeems for 1 STRK worth of SY at maturity.
/// Minted and burned only by its YT contract, which deploys it.
#[starknet::contract]
pub mod PT {
    use contracts::interfaces::IPT;
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address};

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
        sy: ContractAddress,
        yt: ContractAddress,
        expiry: u64,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        name: ByteArray,
        symbol: ByteArray,
        sy: ContractAddress,
        yt: ContractAddress,
        expiry: u64,
    ) {
        self.erc20.initializer(name, symbol);
        self.sy.write(sy);
        self.yt.write(yt);
        self.expiry.write(expiry);
    }

    #[abi(embed_v0)]
    impl PTImpl of IPT<ContractState> {
        fn sy(self: @ContractState) -> ContractAddress {
            self.sy.read()
        }

        fn yt(self: @ContractState) -> ContractAddress {
            self.yt.read()
        }

        fn expiry(self: @ContractState) -> u64 {
            self.expiry.read()
        }

        fn is_expired(self: @ContractState) -> bool {
            get_block_timestamp() >= self.expiry.read()
        }

        fn mint_by_yt(ref self: ContractState, to: ContractAddress, amount: u256) {
            assert(get_caller_address() == self.yt.read(), 'PT: caller is not YT');
            self.erc20.mint(to, amount);
        }

        fn burn_by_yt(ref self: ContractState, from: ContractAddress, amount: u256) {
            assert(get_caller_address() == self.yt.read(), 'PT: caller is not YT');
            self.erc20.burn(from, amount);
        }
    }
}
