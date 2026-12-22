/** Interfaces PADRONIZADAS públicas (ERC-20/721/1155). Usadas apenas como "interface do padrão detectado", sempre rotuladas como tal. */
const fn = (name: string, inputs: [string, string][], outputs: string[] = [], mut = 'nonpayable') => ({ type: 'function', name, stateMutability: mut, inputs: inputs.map(([n, t]) => ({ name: n, type: t })), outputs: outputs.map((t) => ({ name: '', type: t })) });
const ev = (name: string, inputs: [string, string, boolean][]) => ({ type: 'event', name, anonymous: false, inputs: inputs.map(([n, t, i]) => ({ name: n, type: t, indexed: i })) });
export const STANDARD_ABIS: Record<string, unknown[]> = {
  erc20: [
    fn('name', [], ['string'], 'view'), fn('symbol', [], ['string'], 'view'), fn('decimals', [], ['uint8'], 'view'), fn('totalSupply', [], ['uint256'], 'view'),
    fn('balanceOf', [['account', 'address']], ['uint256'], 'view'), fn('allowance', [['owner', 'address'], ['spender', 'address']], ['uint256'], 'view'),
    fn('transfer', [['to', 'address'], ['value', 'uint256']], ['bool']), fn('approve', [['spender', 'address'], ['value', 'uint256']], ['bool']), fn('transferFrom', [['from', 'address'], ['to', 'address'], ['value', 'uint256']], ['bool']),
    ev('Transfer', [['from', 'address', true], ['to', 'address', true], ['value', 'uint256', false]]), ev('Approval', [['owner', 'address', true], ['spender', 'address', true], ['value', 'uint256', false]]),
  ],
  erc721: [
    fn('balanceOf', [['owner', 'address']], ['uint256'], 'view'), fn('ownerOf', [['tokenId', 'uint256']], ['address'], 'view'), fn('getApproved', [['tokenId', 'uint256']], ['address'], 'view'),
    fn('isApprovedForAll', [['owner', 'address'], ['operator', 'address']], ['bool'], 'view'), fn('approve', [['to', 'address'], ['tokenId', 'uint256']]), fn('setApprovalForAll', [['operator', 'address'], ['approved', 'bool']]),
    fn('transferFrom', [['from', 'address'], ['to', 'address'], ['tokenId', 'uint256']]), fn('safeTransferFrom', [['from', 'address'], ['to', 'address'], ['tokenId', 'uint256']]),
    ev('Transfer', [['from', 'address', true], ['to', 'address', true], ['tokenId', 'uint256', true]]), ev('Approval', [['owner', 'address', true], ['approved', 'address', true], ['tokenId', 'uint256', true]]), ev('ApprovalForAll', [['owner', 'address', true], ['operator', 'address', true], ['approved', 'bool', false]]),
  ],
  erc1155: [
    fn('balanceOf', [['account', 'address'], ['id', 'uint256']], ['uint256'], 'view'), fn('balanceOfBatch', [['accounts', 'address[]'], ['ids', 'uint256[]']], ['uint256[]'], 'view'),
    fn('setApprovalForAll', [['operator', 'address'], ['approved', 'bool']]), fn('isApprovedForAll', [['account', 'address'], ['operator', 'address']], ['bool'], 'view'),
    fn('safeTransferFrom', [['from', 'address'], ['to', 'address'], ['id', 'uint256'], ['value', 'uint256'], ['data', 'bytes']]),
    ev('TransferSingle', [['operator', 'address', true], ['from', 'address', true], ['to', 'address', true], ['id', 'uint256', false], ['value', 'uint256', false]]),
    ev('TransferBatch', [['operator', 'address', true], ['from', 'address', true], ['to', 'address', true], ['ids', 'uint256[]', false], ['values', 'uint256[]', false]]),
  ],
};
