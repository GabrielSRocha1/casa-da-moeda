/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/backed_token_factory.json`.
 */
export type BackedTokenFactory = {
  "address": "2aKT3JZTFE6hFerKJjfzFAGdDGCmKNMwWH5q7Zs5Qocz",
  "metadata": {
    "name": "backedTokenFactory",
    "version": "1.0.0",
    "spec": "0.1.0",
    "description": "Casa da Moeda Master Digital — Fabrica de tokens SPL Token-2022 de oferta fixa e lastro garantido"
  },
  "instructions": [
    {
      "name": "createBackedToken",
      "docs": [
        "Cria, cunha, trava e inicializa o Pool — tudo atomico."
      ],
      "discriminator": [
        8,
        77,
        176,
        27,
        148,
        236,
        118,
        153
      ],
      "accounts": [
        {
          "name": "creator",
          "docs": [
            "Criador: paga o aluguel e aporta o lastro."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "factoryAuthority",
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
            ]
          }
        },
        {
          "name": "poolProgram"
        },
        {
          "name": "mint",
          "docs": [
            "Novo mint (Keypair) criado dentro desta instrucao."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "mintAuthority",
          "docs": [
            "queimada ao final."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  105,
                  110,
                  116,
                  95,
                  97,
                  117,
                  116,
                  104,
                  111,
                  114,
                  105,
                  116,
                  121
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
          "name": "pool",
          "docs": [
            "Inicializada pela CPI (pool_stub); aqui so derivamos o endereco."
          ],
          "writable": true
        },
        {
          "name": "lockedTokenVault",
          "docs": [
            "depois que o mint existe (as constraints de conta rodam antes do corpo).",
            "Endereco validado como a ATA canonica esperada."
          ],
          "writable": true
        },
        {
          "name": "quoteMint",
          "docs": [
            "Moeda de lastro (USDC/USDT): deve estar na lista da config."
          ]
        },
        {
          "name": "creatorQuoteAta",
          "docs": [
            "ATA de lastro do criador (origem do aporte)."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "creator"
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
          "name": "poolQuoteVault",
          "docs": [
            "a conta e criada pela CPI (pool_stub)."
          ],
          "writable": true
        },
        {
          "name": "tokenProgram",
          "docs": [
            "Programa de token do MINT emitido: obrigatoriamente Token-2022."
          ],
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram",
          "docs": [
            "Programa de token do LASTRO: pode ser Token classico ou Token-2022."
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
          "name": "args",
          "type": {
            "defined": {
              "name": "createBackedTokenArgs"
            }
          }
        }
      ]
    },
    {
      "name": "initializeConfig",
      "docs": [
        "Inicializa a configuracao global. So o upgrade authority do programa."
      ],
      "discriminator": [
        208,
        127,
        21,
        1,
        194,
        190,
        196,
        70
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "programData",
          "docs": [
            "BPF Loader Upgradeable; dela extraimos o upgrade authority."
          ],
          "pda": {
            "seeds": [
              {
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
            ],
            "program": {
              "kind": "const",
              "value": [
                2,
                168,
                246,
                145,
                78,
                136,
                161,
                176,
                226,
                16,
                21,
                62,
                247,
                99,
                174,
                43,
                0,
                194,
                185,
                61,
                22,
                193,
                36,
                210,
                192,
                83,
                122,
                16,
                4,
                128,
                0,
                0
              ]
            }
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "poolProgram",
          "type": "pubkey"
        },
        {
          "name": "quoteMints",
          "type": {
            "array": [
              "pubkey",
              2
            ]
          }
        }
      ]
    },
    {
      "name": "updateConfig",
      "docs": [
        "Atualiza a configuracao. So o admin."
      ],
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "poolProgram",
          "type": {
            "option": "pubkey"
          }
        },
        {
          "name": "quoteMints",
          "type": {
            "option": {
              "array": [
                "pubkey",
                2
              ]
            }
          }
        },
        {
          "name": "newAdmin",
          "type": {
            "option": "pubkey"
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    }
  ],
  "events": [
    {
      "name": "tokenMintedAndLockedEvent",
      "discriminator": [
        99,
        86,
        162,
        91,
        158,
        125,
        35,
        36
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "zeroTotalSupply",
      "msg": "O supply total nao pode ser zero."
    },
    {
      "code": 6001,
      "name": "unsupportedTotalSupply",
      "msg": "Supply total invalido: use exatamente 25.000.000, 50.000.000 ou 100.000.000."
    },
    {
      "code": 6002,
      "name": "zeroInitialPrice",
      "msg": "O preco inicial nao pode ser zero."
    },
    {
      "code": 6003,
      "name": "zeroInitialDeposit",
      "msg": "O aporte inicial de lastro nao pode ser zero."
    },
    {
      "code": 6004,
      "name": "invalidDecimals",
      "msg": "Casas decimais invalidas: maximo de 9."
    },
    {
      "code": 6005,
      "name": "invalidName",
      "msg": "Nome invalido: maximo de 32 bytes (UTF-8)."
    },
    {
      "code": 6006,
      "name": "invalidSymbol",
      "msg": "Simbolo invalido: maximo de 10 bytes (UTF-8)."
    },
    {
      "code": 6007,
      "name": "invalidUri",
      "msg": "URI invalida: maximo de 200 bytes (UTF-8)."
    },
    {
      "code": 6008,
      "name": "mathOverflow",
      "msg": "Estouro aritmetico no calculo dos montantes."
    },
    {
      "code": 6009,
      "name": "zeroTokensReleased",
      "msg": "Resultaria em zero tokens liberados; aumente o aporte ou reduza o preco."
    },
    {
      "code": 6010,
      "name": "releasedExceedsSupply",
      "msg": "Tokens liberados excedem o supply total travado."
    },
    {
      "code": 6011,
      "name": "quoteMintNotAllowed",
      "msg": "Moeda de lastro (quote mint) nao autorizada na configuracao."
    },
    {
      "code": 6012,
      "name": "invalidPoolProgram",
      "msg": "Programa de Pool diferente do registrado na configuracao."
    },
    {
      "code": 6013,
      "name": "invalidPoolQuoteVault",
      "msg": "Cofre de lastro do Pool nao e a ATA esperada (quote, pool)."
    },
    {
      "code": 6014,
      "name": "unauthorized",
      "msg": "Operacao nao autorizada."
    },
    {
      "code": 6015,
      "name": "mintAuthorityNotBurned",
      "msg": "A autoridade de cunhagem (MintTokens) nao foi queimada."
    },
    {
      "code": 6016,
      "name": "freezeAuthorityPresent",
      "msg": "O mint possui freeze authority; deveria nascer sem nenhuma."
    },
    {
      "code": 6017,
      "name": "supplyMismatch",
      "msg": "Supply cunhado diferente do supply total esperado."
    },
    {
      "code": 6018,
      "name": "vaultNotFullyFunded",
      "msg": "O cofre travado nao recebeu 100% do supply."
    }
  ],
  "types": [
    {
      "name": "config",
      "docs": [
        "Configuracao global da fabrica (PDA unica, seeds [\"config\"])."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "docs": [
              "Admin que pode atualizar a configuracao (via update_config)."
            ],
            "type": "pubkey"
          },
          {
            "name": "poolProgram",
            "docs": [
              "Programa do Pool registrado; unico autorizado a receber a CPI initialize_pool."
            ],
            "type": "pubkey"
          },
          {
            "name": "quoteMints",
            "docs": [
              "Moedas de lastro permitidas. Convencao: [0] = USDC, [1] = USDT."
            ],
            "type": {
              "array": [
                "pubkey",
                2
              ]
            }
          },
          {
            "name": "bump",
            "docs": [
              "Bump da PDA de config."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "createBackedTokenArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "uri",
            "type": "string"
          },
          {
            "name": "decimals",
            "type": "u8"
          },
          {
            "name": "totalSupply",
            "docs": [
              "Supply total em tokens INTEIROS (25M / 50M / 100M)."
            ],
            "type": "u64"
          },
          {
            "name": "initialPrice",
            "docs": [
              "Unidades minimas do lastro por 1 token INTEIRO."
            ],
            "type": "u64"
          },
          {
            "name": "initialDeposit",
            "docs": [
              "Unidades minimas do lastro aportadas na criacao."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "tokenMintedAndLockedEvent",
      "docs": [
        "Emitido ao final de um `create_backed_token` bem-sucedido."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "lockedTokenVault",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "totalSupplyLocked",
            "type": "u64"
          },
          {
            "name": "tokensReleased",
            "type": "u64"
          },
          {
            "name": "initialPrice",
            "type": "u64"
          },
          {
            "name": "initialDeposit",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    }
  ]
};
