use starknet::ContractAddress;

#[starknet::interface]
pub trait IMockERC20<TState> {
    fn mint(ref self: TState, to: ContractAddress, amount: u256);
}

#[starknet::interface]
pub trait IMockVault<TState> {
    fn set_rate(ref self: TState, rate: u256);
    fn rate(self: @TState) -> u256;
}

/// Test token standing in for STRK.
#[starknet::contract]
pub mod MockERC20 {
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::ContractAddress;
    use super::IMockERC20;

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
    }

    #[constructor]
    fn constructor(ref self: ContractState, name: ByteArray, symbol: ByteArray) {
        self.erc20.initializer(name, symbol);
    }

    #[abi(embed_v0)]
    impl MockERC20Impl of IMockERC20<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            self.erc20.mint(to, amount);
        }
    }
}

/// ERC-4626-style vault standing in for xSTRK. The admin sets the exchange rate.
#[starknet::contract]
pub mod MockVault {
    use contracts::interfaces::{IERC20Dispatcher, IERC20DispatcherTrait, IERC4626};
    use contracts::math::ONE;
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};
    use super::IMockVault;

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
        asset: ContractAddress,
        rate: u256,
        admin: ContractAddress,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
    }

    #[constructor]
    fn constructor(ref self: ContractState, asset: ContractAddress, admin: ContractAddress) {
        self.erc20.initializer("Mock xSTRK", "mxSTRK");
        self.asset.write(asset);
        self.rate.write(ONE);
        self.admin.write(admin);
    }

    #[abi(embed_v0)]
    impl VaultImpl of IERC4626<ContractState> {
        fn asset(self: @ContractState) -> ContractAddress {
            self.asset.read()
        }

        fn convert_to_assets(self: @ContractState, shares: u256) -> u256 {
            shares * self.rate.read() / ONE
        }

        fn preview_deposit(self: @ContractState, assets: u256) -> u256 {
            assets * ONE / self.rate.read()
        }

        fn deposit(ref self: ContractState, assets: u256, receiver: ContractAddress) -> u256 {
            let shares = assets * ONE / self.rate.read();
            let paid = IERC20Dispatcher { contract_address: self.asset.read() }
                .transfer_from(get_caller_address(), get_contract_address(), assets);
            assert(paid, 'Vault: transfer failed');
            self.erc20.mint(receiver, shares);
            shares
        }
    }

    #[abi(embed_v0)]
    impl MockVaultImpl of IMockVault<ContractState> {
        fn set_rate(ref self: ContractState, rate: u256) {
            assert(get_caller_address() == self.admin.read(), 'Vault: not admin');
            assert(rate > 0, 'Vault: zero rate');
            self.rate.write(rate);
        }

        fn rate(self: @ContractState) -> u256 {
            self.rate.read()
        }
    }
}
