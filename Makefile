.PHONY: test test-fork demo install
install:
	cd agent && npm install && cd ../contracts && forge build && cd ../agent && npm run build:abi
test:
	cd contracts && forge test
	cd agent && npm test
test-fork:  # runs the vault against the REAL HSK USDC on a local fork (nothing is broadcast)
	cd contracts && HSK_FORK=1 forge test --match-path "test/fork/*" -vv
demo:
	cd agent && npm run demo
