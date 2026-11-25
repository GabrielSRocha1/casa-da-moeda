/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/liquidity_pool.json`.
 */
export type LiquidityPool = {
  "address": "8s6tidxYJf21N2MNeupmyGEoQpNSMKKimfnTtsX9SQcN",
  "metadata": {
    "name": "liquidityPool",
    "version": "1.0.0",
    "spec": "0.1.0",
    "description": "Casa da Moeda Master Digital — Pool de Liquidez & Swap Interno (preco = reserva/circulacao)"
  },
  "instructions": [
    {
      "name": "acceptFeeAuthority",
      "discriminator": [
        109,
        14,
        135,
        142,
        170,
        250,
        189,
        240
      ],
      "accounts": [
        {
          "name": "newAuthority",
          "signer": true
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
                "path": "pool.token_mint",
                "account": "poolState"
              },
              {
                "kind": "account",
                "path": "pool.reserve_mint",
                "account": "poolState"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "buyTokens",
      "discriminator": [
        189,
        21,
        230,
        133,
        247,
        2,
        110,
        42
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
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
                "path": "tokenMint"
              },
              {
                "kind": "account",
                "path": "reserveMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "lockedTokenVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "feeVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "buyerTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "buyer"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "tokenMint"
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
          "name": "buyerReserveAccount",
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "reserveTokenProgram"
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
          "name": "amountIn",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initConfig",
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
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
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  215,
                  130,
                  188,
                  159,
                  148,
                  163,
                  243,
                  129,
                  190,
                  35,
                  246,
                  214,
                  228,
                  240,
                  79,
                  177,
                  54,
                  115,
                  115,
                  84,
                  174,
                  97,
                  85,
                  218,
                  203,
                  155,
                  9,
                  155,
                  98,
                  25,
                  103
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
          "name": "issuerProgram",
          "type": "pubkey"
        },
        {
          "name": "reserveMints",
          "type": {
            "vec": "pubkey"
          }
        }
      ]
    },
    {
      "name": "initializePool",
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
          "name": "issuerAuthority",
          "docs": [
            "Autorizador: PDA [\"factory\"] do programa emissor (via CPI) ou, sob a",
            "feature `devnet`, o admin da config. Validado no handler."
          ],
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
          "name": "payer",
          "docs": [
            "Paga o aluguel e fornece o deposito inicial de lastro."
          ],
          "writable": true,
          "signer": true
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
                "path": "tokenMint"
              },
              {
                "kind": "account",
                "path": "reserveMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint"
        },
        {
          "name": "reserveMint"
        },
        {
          "name": "lockedTokenVault",
          "docs": [
            "Cofre travado (estoque): ATA(token_mint, pool), ja contendo 100% do supply."
          ],
          "writable": true
        },
        {
          "name": "reserveVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  115,
                  101,
                  114,
                  118,
                  101,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "pool"
              }
            ]
          }
        },
        {
          "name": "feeVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "pool"
              }
            ]
          }
        },
        {
          "name": "payerReserveAccount",
          "writable": true
        },
        {
          "name": "initialRecipientTokenAccount",
          "docs": [
            "Recebe os `tokens_released` iniciais (pode vender de volta — resgate 1:1",
            "proporcional, nao e rug-pull)."
          ],
          "writable": true
        },
        {
          "name": "tokenProgram"
        },
        {
          "name": "reserveTokenProgram"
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
              "name": "initializePoolArgs"
            }
          }
        }
      ]
    },
    {
      "name": "injectLiquidity",
      "discriminator": [
        37,
        98,
        210,
        119,
        88,
        97,
        95,
        136
      ],
      "accounts": [
        {
          "name": "depositor",
          "writable": true,
          "signer": true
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
                "path": "tokenMint"
              },
              {
                "kind": "account",
                "path": "reserveMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "depositorReserveAccount",
          "writable": true
        },
        {
          "name": "reserveTokenProgram"
        }
      ],
      "args": [
        {
          "name": "amountIn",
          "type": "u64"
        }
      ]
    },
    {
      "name": "proposeFeeAuthority",
      "discriminator": [
        227,
        159,
        241,
        145,
        209,
        220,
        201,
        222
      ],
      "accounts": [
        {
          "name": "feeAuthority",
          "signer": true,
          "relations": [
            "pool"
          ]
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
                "path": "pool.token_mint",
                "account": "poolState"
              },
              {
                "kind": "account",
                "path": "pool.reserve_mint",
                "account": "poolState"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newAuthority",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "sellTokens",
      "discriminator": [
        114,
        242,
        25,
        12,
        62,
        126,
        92,
        2
      ],
      "accounts": [
        {
          "name": "seller",
          "writable": true,
          "signer": true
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
                "path": "tokenMint"
              },
              {
                "kind": "account",
                "path": "reserveMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "lockedTokenVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveVault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "sellerTokenAccount",
          "writable": true
        },
        {
          "name": "sellerReserveAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "seller"
              },
              {
                "kind": "account",
                "path": "reserveTokenProgram"
              },
              {
                "kind": "account",
                "path": "reserveMint"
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
          "name": "tokenProgram"
        },
        {
          "name": "reserveTokenProgram"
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
          "name": "tokenAmount",
          "type": "u64"
        },
        {
          "name": "minAmountOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setBuyPaused",
      "discriminator": [
        99,
        47,
        117,
        120,
        230,
        177,
        161,
        161
      ],
      "accounts": [
        {
          "name": "pauseAuthority",
          "signer": true,
          "relations": [
            "pool"
          ]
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
                "path": "pool.token_mint",
                "account": "poolState"
              },
              {
                "kind": "account",
                "path": "pool.reserve_mint",
                "account": "poolState"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setIssuerProgram",
      "discriminator": [
        72,
        32,
        221,
        122,
        134,
        151,
        208,
        6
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
          "name": "issuerProgram",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setReserveMints",
      "discriminator": [
        103,
        72,
        8,
        1,
        32,
        166,
        198,
        44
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
          "name": "reserveMints",
          "type": {
            "vec": "pubkey"
          }
        }
      ]
    },
    {
      "name": "withdrawFees",
      "discriminator": [
        198,
        212,
        171,
        109,
        144,
        215,
        174,
        89
      ],
      "accounts": [
        {
          "name": "feeAuthority",
          "signer": true,
          "relations": [
            "pool"
          ]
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
                "path": "tokenMint"
              },
              {
                "kind": "account",
                "path": "reserveMint"
              }
            ]
          }
        },
        {
          "name": "tokenMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "reserveMint",
          "relations": [
            "pool"
          ]
        },
        {
          "name": "feeVault",
          "docs": [
            "So o fee_vault e a origem — NUNCA o reserve_vault."
          ],
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "recipient",
          "writable": true
        },
        {
          "name": "reserveTokenProgram"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "globalConfig",
      "discriminator": [
        149,
        8,
        156,
        202,
        160,
        252,
        176,
        217
      ]
    },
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
  "events": [
    {
      "name": "buyPausedChanged",
      "discriminator": [
        183,
        223,
        50,
        168,
        244,
        140,
        88,
        29
      ]
    },
    {
      "name": "feesWithdrawn",
      "discriminator": [
        234,
        15,
        0,
        119,
        148,
        241,
        40,
        21
      ]
    },
    {
      "name": "liquidityInjected",
      "discriminator": [
        32,
        135,
        218,
        153,
        60,
        193,
        236,
        60
      ]
    },
    {
      "name": "poolInitialized",
      "discriminator": [
        100,
        118,
        173,
        87,
        12,
        198,
        254,
        229
      ]
    },
    {
      "name": "tokensBought",
      "discriminator": [
        151,
        148,
        173,
        226,
        128,
        30,
        249,
        190
      ]
    },
    {
      "name": "tokensSold",
      "discriminator": [
        217,
        83,
        68,
        137,
        134,
        225,
        94,
        45
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "zeroAmount",
      "msg": "Valor deve ser maior que zero."
    },
    {
      "code": 6001,
      "name": "zeroOutput",
      "msg": "Operacao resultaria em zero."
    },
    {
      "code": 6002,
      "name": "mathOverflow",
      "msg": "Estouro aritmetico."
    },
    {
      "code": 6003,
      "name": "divByZero",
      "msg": "Divisao por zero."
    },
    {
      "code": 6004,
      "name": "unauthorized",
      "msg": "Operacao nao autorizada."
    },
    {
      "code": 6005,
      "name": "invalidFeeBps",
      "msg": "Taxa acima do limite (maximo 5%)."
    },
    {
      "code": 6006,
      "name": "invalidDecimals",
      "msg": "Decimais do token invalidos (maximo 9)."
    },
    {
      "code": 6007,
      "name": "invalidPrice",
      "msg": "Preco inicial invalido."
    },
    {
      "code": 6008,
      "name": "invalidDeposit",
      "msg": "Deposito inicial invalido."
    },
    {
      "code": 6009,
      "name": "sameMint",
      "msg": "Token e lastro nao podem ser o mesmo mint."
    },
    {
      "code": 6010,
      "name": "reserveMintNotAllowed",
      "msg": "Moeda de lastro nao esta na allowlist."
    },
    {
      "code": 6011,
      "name": "allowlistFull",
      "msg": "Lista de lastros permitidos cheia (maximo 8)."
    },
    {
      "code": 6012,
      "name": "invalidIssuer",
      "msg": "Emissor (issuer) invalido: assinatura da Casa da Moeda ausente."
    },
    {
      "code": 6013,
      "name": "mintAuthorityNotBurned",
      "msg": "A mint authority do token nao foi queimada."
    },
    {
      "code": 6014,
      "name": "freezeAuthorityPresent",
      "msg": "O token possui freeze authority."
    },
    {
      "code": 6015,
      "name": "supplyMismatch",
      "msg": "Supply cunhado difere do cofre travado (100% deve estar no cofre)."
    },
    {
      "code": 6016,
      "name": "invalidReleased",
      "msg": "Tokens liberados invalidos (0 < liberados <= supply)."
    },
    {
      "code": 6017,
      "name": "forbiddenTokenExtension",
      "msg": "Extensao Token-2022 proibida (so MetadataPointer/TokenMetadata sao permitidas)."
    },
    {
      "code": 6018,
      "name": "slippageExceeded",
      "msg": "Slippage excedido."
    },
    {
      "code": 6019,
      "name": "buyPaused",
      "msg": "Compras e injecoes estao pausadas."
    },
    {
      "code": 6020,
      "name": "noCirculatingSupply",
      "msg": "Sem circulante: injecao bloqueada para evitar fundos orfaos."
    },
    {
      "code": 6021,
      "name": "insufficientReserve",
      "msg": "Reserva de lastro insuficiente."
    },
    {
      "code": 6022,
      "name": "insufficientInventory",
      "msg": "Estoque de tokens no cofre insuficiente."
    },
    {
      "code": 6023,
      "name": "notPendingFeeAuthority",
      "msg": "Nao ha rotacao de fee_authority pendente para esta conta."
    },
    {
      "code": 6024,
      "name": "accountingMismatch",
      "msg": "Contabilidade interna divergente do saldo do cofre."
    }
  ],
  "types": [
    {
      "name": "buyPausedChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "paused",
            "type": "bool"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "feesWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "feeAuthority",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "globalConfig",
      "docs": [
        "Configuracao global (PDA [\"config\"])."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "docs": [
              "Admin (pode atualizar a allowlist; no modo devnet, assina initialize_pool direto)."
            ],
            "type": "pubkey"
          },
          {
            "name": "issuerProgram",
            "docs": [
              "Programa emissor autorizado (a \"Casa da Moeda\" / backed_token_factory).",
              "So a PDA [\"factory\"] deste programa pode criar pools (fora do modo devnet)."
            ],
            "type": "pubkey"
          },
          {
            "name": "reserveMints",
            "docs": [
              "Lastros permitidos (USDC/USDT...). Preenchidos ate `reserve_mint_count`."
            ],
            "type": {
              "array": [
                "pubkey",
                8
              ]
            }
          },
          {
            "name": "reserveMintCount",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "initializePoolArgs",
      "type": {
        "kind": "struct",
        "fields": [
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
            "name": "totalSupply",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "liquidityInjected",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountIn",
            "type": "u64"
          },
          {
            "name": "reserveBalance",
            "type": "u64"
          },
          {
            "name": "circulatingSupply",
            "type": "u64"
          },
          {
            "name": "priceAfter",
            "type": "u128"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "poolInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "reserveMint",
            "type": "pubkey"
          },
          {
            "name": "totalSupply",
            "type": "u64"
          },
          {
            "name": "circulatingSupply",
            "type": "u64"
          },
          {
            "name": "reserveBalance",
            "type": "u64"
          },
          {
            "name": "initialPrice",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "type": "u16"
          },
          {
            "name": "priceAfter",
            "type": "u128"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "poolState",
      "docs": [
        "Estado do pool (PDA [\"pool\", token_mint, reserve_mint]).",
        "",
        "Nenhum campo, instrucao ou autoridade retira lastro do `reserve_vault` exceto",
        "`sell_tokens`. A pausa cobre apenas compra/injecao; a venda nunca e pausavel."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "tokenMint",
            "type": "pubkey"
          },
          {
            "name": "reserveMint",
            "type": "pubkey"
          },
          {
            "name": "lockedTokenVault",
            "type": "pubkey"
          },
          {
            "name": "reserveVault",
            "type": "pubkey"
          },
          {
            "name": "feeVault",
            "type": "pubkey"
          },
          {
            "name": "tokenDecimals",
            "type": "u8"
          },
          {
            "name": "reserveDecimals",
            "type": "u8"
          },
          {
            "name": "totalSupply",
            "docs": [
              "Supply total (imutavel). Invariante I4: locked_token_vault.amount + circulating == total."
            ],
            "type": "u64"
          },
          {
            "name": "circulatingSupply",
            "docs": [
              "Tokens fora do cofre (em poder do publico)."
            ],
            "type": "u64"
          },
          {
            "name": "reserveBalance",
            "docs": [
              "Contabilidade interna do lastro (I3: == reserve_vault.amount sem doacoes diretas)."
            ],
            "type": "u64"
          },
          {
            "name": "feeBalance",
            "docs": [
              "Contabilidade interna das taxas acumuladas (== fee_vault.amount)."
            ],
            "type": "u64"
          },
          {
            "name": "initialPrice",
            "docs": [
              "Preco inicial: unidades minimas do lastro por 1 token inteiro (imutavel)."
            ],
            "type": "u64"
          },
          {
            "name": "feeBps",
            "docs": [
              "Taxa de compra em bps, imutavel (<= 500)."
            ],
            "type": "u16"
          },
          {
            "name": "buyPaused",
            "docs": [
              "Pausa de compra/injecao. A venda NUNCA e pausada."
            ],
            "type": "bool"
          },
          {
            "name": "pauseAuthority",
            "type": "pubkey"
          },
          {
            "name": "feeAuthority",
            "type": "pubkey"
          },
          {
            "name": "pendingFeeAuthority",
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "reserveVaultBump",
            "type": "u8"
          },
          {
            "name": "feeVaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "tokensBought",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountIn",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "tokensOut",
            "type": "u64"
          },
          {
            "name": "reserveBalance",
            "type": "u64"
          },
          {
            "name": "circulatingSupply",
            "type": "u64"
          },
          {
            "name": "priceAfter",
            "type": "u128"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "tokensSold",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pool",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "tokensIn",
            "type": "u64"
          },
          {
            "name": "amountOut",
            "type": "u64"
          },
          {
            "name": "reserveBalance",
            "type": "u64"
          },
          {
            "name": "circulatingSupply",
            "type": "u64"
          },
          {
            "name": "priceAfter",
            "type": "u128"
          },
          {
            "name": "slot",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
