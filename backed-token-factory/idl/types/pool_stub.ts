/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/pool_stub.json`.
 */
export type PoolStub = {
  "address": "4XqzcpByjz6fbrSpebyqeDudabo3F3NRu7Paa3kyDwg2",
  "metadata": {
    "name": "poolStub",
    "version": "1.0.0",
    "spec": "0.1.0",
    "description": "DUBLE DE TESTE do Contrato do Criador de Pool — mesma assinatura de initialize_pool. NAO usar em producao."
  },
  "instructions": [
    {
      "name": "initializePool",
      "docs": [
        "Mesma assinatura esperada do Pool real. Criado SOMENTE por CPI da fabrica."
      ],
      "discriminator": [
        95,
        180,
        10,
        172,
        84,
        174,
        232,
        40
      ],
      "accounts": [
        {
          "name": "factoryAuthority",
          "docs": [
            "PDA [\"factory\"] da fabrica autorizada; deve assinar (via CPI) e casar o endereco."
          ],
          "signer": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  97,
                  99,
                  116,
                  111,
                  114,
                  121
                ]
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                23,
                100,
                182,
                196,
                60,
                197,
                146,
                255,
                137,
                177,
                146,
                74,
                211,
                31,
                95,
                90,
                187,
                160,
                171,
                172,
                84,
                196,
                104,
                41,
                53,
                29,
                187,
                48,
                188,
                132,
                210,
                183
              ]
            }
          }
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "payer",
          "docs": [
            "Paga o aluguel (pool + cofre de lastro) e aporta o lastro. E o criador."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "mint"
        },
        {
          "name": "lockedTokenVault"
        },
        {
          "name": "quoteMint"
        },
        {
          "name": "poolQuoteVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "pool"
              },
              {
                "kind": "account",
                "path": "quoteTokenProgram"
              },
              {
                "kind": "account",
                "path": "quoteMint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "creatorQuoteAta",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "docs": [
            "Programa de token do MINT (Token-2022). Mantido por paridade de assinatura."
          ]
        },
        {
          "name": "quoteTokenProgram",
          "docs": [
            "Programa de token do LASTRO (classico ou Token-2022)."
          ]
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "initialDeposit",
          "type": "u64"
        },
        {
          "name": "initialPrice",
          "type": "u64"
        },
        {
          "name": "tokensReleased",
          "type": "u64"
        },
        {
          "name": "totalSupplyLocked",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "poolState",
      "discriminator": [
        247,
        237,
        227,
        245,
        215,
        195,
        222,
        70
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "mintAuthorityPresent",
      "msg": "[pool_stub] mint ainda possui mint authority."
    },
    {
      "code": 6001,
      "name": "freezeAuthorityPresent",
      "msg": "[pool_stub] mint possui freeze authority."
    },
    {
      "code": 6002,
      "name": "supplyMismatch",
      "msg": "[pool_stub] supply diferente do total travado esperado."
    },
    {
      "code": 6003,
      "name": "vaultOwnerMismatch",
      "msg": "[pool_stub] cofre travado nao pertence ao Pool."
    },
    {
      "code": 6004,
      "name": "vaultMintMismatch",
      "msg": "[pool_stub] cofre travado tem mint diferente."
    },
    {
      "code": 6005,
      "name": "vaultNotFullyFunded",
      "msg": "[pool_stub] cofre travado nao recebeu 100% do supply."
    },
    {
      "code": 6006,
      "name": "invalidReleased",
      "msg": "[pool_stub] tokens liberados invalidos."
    }
  ],
  "types": [
    {
      "name": "poolState",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "quoteMint",
            "type": "pubkey"
          },
          {
            "name": "lockedTokenVault",
            "type": "pubkey"
          },
          {
            "name": "poolQuoteVault",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "initialPrice",
            "type": "u64"
          },
          {
            "name": "tokensReleased",
            "type": "u64"
          },
          {
            "name": "totalSupplyLocked",
            "type": "u64"
          },
          {
            "name": "initialDeposit",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    }
  ]
};
