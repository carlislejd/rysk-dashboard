// Wallet links follow the networks with receipt-verified Rysk activity.
const traderExplorers = [
    {id: 999, network: 'hyperevm', name: 'HyperEVMScan', origin: 'https://hyperevmscan.io'},
    {id: 1, network: 'ethereum', name: 'Etherscan', origin: 'https://etherscan.io'},
];

function walletExplorers(address, chainIds, selectedNetwork) {
    if (!/^0x[0-9a-f]{40}$/i.test(address) || !Array.isArray(chainIds)) return [];
    const choices = traderExplorers.filter(explorer => chainIds.includes(explorer.id));
    const selected = choices.find(explorer => explorer.network === selectedNetwork);
    const ordered = selected ? [selected, ...choices.filter(explorer => explorer !== selected)] : choices;
    return ordered.map(explorer => ({...explorer, href: explorer.origin + '/address/' + address}));
}
