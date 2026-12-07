/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/custom_token_factory.json`.
 */
export type CustomTokenFactory = {
  "address": "9xb1cZs5BakzzBidR38mCk97pM3PvK3peCigDWD2EDix",
  "metadata": {
    "name": "customTokenFactory",
    "version": "1.0.0",
    "spec": "0.1.0",
    "description": "Casa da Moeda Master Digital — Fabrica de tokens customizaveis (SPL / Token-2022): metadados, categoria, revogacao opcional de autoridades, taxa de transferencia, deflacao e reflexao"
  },
  "instructions": [
    {
      "name": "claimReflection",
      "docs": [
        "Holder saca sua reflexao acumulada."
      ],
      "discriminator": [
        253,
        6,
        188,
        121,
        66,
        75,
        239,
        105
      ],
      "accounts": [
        {
          "name": "holder",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint",
          "relations": [
            "feeConfig"
          ]
        },
        {
          "name": "feeConfig",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  99,
                  102,
                  103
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
          "name": "holderTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "holder"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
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
          "name": "holderReward",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  104,
                  111,
                  108,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              },
              {
                "kind": "account",
                "path": "holder"
              }
            ]
          }
        },
        {
          "name": "reflectionAuth",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  102,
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
          "name": "reflectionVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "reflectionAuth"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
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
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "createCustomToken",
      "docs": [
        "Cria um token SPL classico ou Token-2022 conforme as flags."
      ],
      "discriminator": [
        100,
        227,
        3,
        150,
        94,
        144,
        85,
        199
      ],
      "accounts": [
        {
          "name": "creator",
          "docs": [
            "Criador: paga o aluguel e e a autoridade inicial do mint."
          ],
          "writable": true,
          "signer": true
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
          "name": "creatorTokenAccount",
          "writable": true
        },
        {
          "name": "tokenInfo",
          "docs": [
            "Registro on-chain do token (categoria, flags, etc.)."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  102,
                  111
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
          "name": "tokenProgram",
          "docs": [
            "SPL Token classico OU Token-2022 — o cliente escolhe passando o programa certo."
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
              "name": "createCustomTokenArgs"
            }
          }
        }
      ]
    },
    {
      "name": "distributeFees",
      "docs": [
        "Saca e distribui a taxa coletada: queima + reflexao + carteiras."
      ],
      "discriminator": [
        120,
        56,
        27,
        7,
        53,
        176,
        113,
        186
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Qualquer um pode acionar a distribuicao (paga o aluguel das ATAs de cofre, se faltarem)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "mint",
          "writable": true,
          "relations": [
            "feeConfig"
          ]
        },
        {
          "name": "feeConfig",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  99,
                  102,
                  103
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
          "name": "feeAuth",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  95,
                  97,
                  117,
                  116,
                  104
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
          "name": "treasury",
          "writable": true
        },
        {
          "name": "reflectionAuth",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  101,
                  102,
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
          "name": "reflectionVault",
          "writable": true
        },
        {
          "name": "tokenProgram"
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
      "args": []
    },
    {
      "name": "harvestFees",
      "docs": [
        "Recolhe as taxas retidas das contas de holders para o mint (permissionless)."
      ],
      "discriminator": [
        90,
        149,
        158,
        241,
        163,
        186,
        155,
        202
      ],
      "accounts": [
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "tokenProgram"
        }
      ],
      "args": []
    },
    {
      "name": "initializeBacking",
      "docs": [
        "Registra o LASTRO do token: preco inicial + aporte (reserva travada em USDC).",
        "So o criador do token; uma unica vez por mint."
      ],
      "discriminator": [
        98,
        42,
        60,
        214,
        67,
        210,
        182,
        18
      ],
      "accounts": [
        {
          "name": "creator",
          "docs": [
            "Criador do token e dono do aporte (USDC)."
          ],
          "writable": true,
          "signer": true,
          "relations": [
            "tokenInfo"
          ]
        },
        {
          "name": "mint"
        },
        {
          "name": "tokenInfo",
          "docs": [
            "Registro do token: garante que quem lastreia e o criador."
          ],
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  102,
                  111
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
          "name": "quoteMint",
          "docs": [
            "Mint da moeda de cotacao/lastro (ex.: USDC)."
          ]
        },
        {
          "name": "backing",
          "docs": [
            "Registro do lastro (criado aqui, uma unica vez por mint)."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  97,
                  99,
                  107,
                  105,
                  110,
                  103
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
          "name": "creatorQuoteAccount",
          "docs": [
            "Conta de origem do aporte (saldo em USDC do criador)."
          ],
          "writable": true
        },
        {
          "name": "reserveVault",
          "docs": [
            "Cofre de reserva: ATA(backing, quote_mint), criado nesta instrucao."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "backing"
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
          "name": "quoteTokenProgram"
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
          "name": "initialPrice",
          "type": "u64"
        },
        {
          "name": "depositAmount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initializeFeeConfig",
      "docs": [
        "Registra a configuracao de taxa (rateio/deflacao/reflexao). So o criador."
      ],
      "discriminator": [
        62,
        162,
        20,
        133,
        121,
        65,
        145,
        27
      ],
      "accounts": [
        {
          "name": "creator",
          "writable": true,
          "signer": true,
          "relations": [
            "tokenInfo"
          ]
        },
        {
          "name": "mint",
          "relations": [
            "tokenInfo"
          ]
        },
        {
          "name": "tokenInfo",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  102,
                  111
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
          "name": "feeConfig",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  99,
                  102,
                  103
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
          "name": "tokenProgram"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "deflationBurnBps",
          "type": "u16"
        },
        {
          "name": "reflectionBps",
          "type": "u16"
        },
        {
          "name": "reflectionMinHold",
          "type": "u64"
        },
        {
          "name": "recipients",
          "type": {
            "vec": {
              "defined": {
                "name": "feeRecipient"
              }
            }
          }
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "holderReward",
      "discriminator": [
        230,
        72,
        208,
        196,
        209,
        250,
        232,
        195
      ]
    },
    {
      "name": "tokenBacking",
      "discriminator": [
        173,
        120,
        252,
        133,
        124,
        56,
        65,
        233
      ]
    },
    {
      "name": "tokenFeeConfig",
      "discriminator": [
        40,
        17,
        202,
        59,
        237,
        219,
        208,
        82
      ]
    },
    {
      "name": "tokenInfo",
      "discriminator": [
        109,
        162,
        52,
        125,
        77,
        166,
        37,
        202
      ]
    }
  ],
  "events": [
    {
      "name": "backingInitializedEvent",
      "discriminator": [
        121,
        246,
        11,
        80,
        246,
        58,
        14,
        147
      ]
    },
    {
      "name": "customTokenCreatedEvent",
      "discriminator": [
        77,
        42,
        18,
        96,
        140,
        45,
        0,
        155
      ]
    },
    {
      "name": "feeConfigInitializedEvent",
      "discriminator": [
        126,
        55,
        184,
        96,
        120,
        46,
        19,
        178
      ]
    },
    {
      "name": "feesDistributedEvent",
      "discriminator": [
        95,
        72,
        218,
        211,
        175,
        186,
        41,
        255
      ]
    },
    {
      "name": "reflectionClaimedEvent",
      "discriminator": [
        42,
        2,
        207,
        177,
        72,
        83,
        229,
        31
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidName",
      "msg": "Nome invalido: maximo de 32 bytes (UTF-8)."
    },
    {
      "code": 6001,
      "name": "invalidSymbol",
      "msg": "Simbolo invalido: maximo de 10 bytes (UTF-8)."
    },
    {
      "code": 6002,
      "name": "invalidUri",
      "msg": "URI invalida: maximo de 200 bytes (UTF-8)."
    },
    {
      "code": 6003,
      "name": "invalidDecimals",
      "msg": "Casas decimais invalidas: maximo de 9."
    },
    {
      "code": 6004,
      "name": "zeroSupply",
      "msg": "O supply inicial nao pode ser zero."
    },
    {
      "code": 6005,
      "name": "invalidCategory",
      "msg": "Categoria invalida: 0 = cripto moeda, 1 = utility token."
    },
    {
      "code": 6006,
      "name": "invalidTransferFee",
      "msg": "Taxa de transferencia invalida: maximo de 1000 bps (10%)."
    },
    {
      "code": 6007,
      "name": "requiresToken2022",
      "msg": "Taxa, deflacao e reflexao exigem Token-2022."
    },
    {
      "code": 6008,
      "name": "feeRecipientsRequired",
      "msg": "Carteiras recebedoras obrigatorias quando ha taxa."
    },
    {
      "code": 6009,
      "name": "tooManyFeeRecipients",
      "msg": "Maximo de 4 carteiras recebedoras."
    },
    {
      "code": 6010,
      "name": "feeSplitNot100",
      "msg": "A soma dos bps das carteiras recebedoras deve ser 10000."
    },
    {
      "code": 6011,
      "name": "feeMechanicsOver100",
      "msg": "Deflacao + reflexao nao podem exceder 100% da taxa."
    },
    {
      "code": 6012,
      "name": "invalidDeflation",
      "msg": "Percentual de deflacao invalido."
    },
    {
      "code": 6013,
      "name": "invalidReflection",
      "msg": "Percentual de reflexao invalido."
    },
    {
      "code": 6014,
      "name": "mathOverflow",
      "msg": "Estouro aritmetico."
    },
    {
      "code": 6015,
      "name": "unauthorized",
      "msg": "Operacao nao autorizada."
    },
    {
      "code": 6016,
      "name": "belowMinHold",
      "msg": "Retencao minima nao atingida para sacar reflexao."
    },
    {
      "code": 6017,
      "name": "nothingToDistribute",
      "msg": "Nada a distribuir/sacar."
    },
    {
      "code": 6018,
      "name": "feeConfigMismatch",
      "msg": "Conta de taxa (fee config) nao corresponde ao mint."
    },
    {
      "code": 6019,
      "name": "zeroPrice",
      "msg": "O preco inicial do lastro nao pode ser zero."
    },
    {
      "code": 6020,
      "name": "zeroDeposit",
      "msg": "O aporte de lastro nao pode ser zero."
    },
    {
      "code": 6021,
      "name": "backingMintMismatch",
      "msg": "Conta de lastro nao corresponde ao mint/quote informado."
    }
  ],
  "types": [
    {
      "name": "backingInitializedEvent",
      "docs": [
        "Emitido quando o lastro de um token e inicializado."
      ],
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
            "name": "initialPrice",
            "type": "u64"
          },
          {
            "name": "deposit",
            "type": "u64"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "createCustomTokenArgs",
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
            "name": "category",
            "docs": [
              "0 = cripto moeda, 1 = utility token."
            ],
            "type": "u8"
          },
          {
            "name": "isToken2022",
            "docs": [
              "true = Token-2022 (Token Extensions); false = SPL Token classico."
            ],
            "type": "bool"
          },
          {
            "name": "initialSupply",
            "docs": [
              "Supply inicial em UNIDADES MINIMAS (ja multiplicado por 10^decimals)."
            ],
            "type": "u64"
          },
          {
            "name": "revokeMint",
            "docs": [
              "Revogacoes OPCIONAIS."
            ],
            "type": "bool"
          },
          {
            "name": "revokeFreeze",
            "type": "bool"
          },
          {
            "name": "revokeUpdate",
            "type": "bool"
          },
          {
            "name": "transferFeeBps",
            "docs": [
              "Taxa de transferencia (bps, <= 1000). 0 = sem taxa. Exige Token-2022."
            ],
            "type": "u16"
          },
          {
            "name": "hookEnabled",
            "docs": [
              "Habilita a extensao Transfer Hook (anti-baleia/anti-bot/blacklist). Exige Token-2022."
            ],
            "type": "bool"
          },
          {
            "name": "deflationEnabled",
            "docs": [
              "Flags que, junto com a taxa, exigem Token-2022 (validacao cruzada)."
            ],
            "type": "bool"
          },
          {
            "name": "reflectionEnabled",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "customTokenCreatedEvent",
      "docs": [
        "Emitido quando um token customizavel e criado."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "isToken2022",
            "type": "bool"
          },
          {
            "name": "category",
            "type": "u8"
          },
          {
            "name": "decimals",
            "type": "u8"
          },
          {
            "name": "initialSupply",
            "type": "u64"
          },
          {
            "name": "transferFeeBps",
            "type": "u16"
          },
          {
            "name": "revokeMint",
            "type": "bool"
          },
          {
            "name": "revokeFreeze",
            "type": "bool"
          },
          {
            "name": "revokeUpdate",
            "type": "bool"
          },
          {
            "name": "hookEnabled",
            "type": "bool"
          },
          {
            "name": "timestamp",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "feeConfigInitializedEvent",
      "docs": [
        "Emitido quando a configuracao de taxa e inicializada."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "transferFeeBps",
            "type": "u16"
          },
          {
            "name": "deflationBurnBps",
            "type": "u16"
          },
          {
            "name": "reflectionBps",
            "type": "u16"
          },
          {
            "name": "reflectionMinHold",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "feeRecipient",
      "docs": [
        "Carteira recebedora de taxa com seu percentual (bps do montante distribuido)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "wallet",
            "type": "pubkey"
          },
          {
            "name": "bps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "feesDistributedEvent",
      "docs": [
        "Emitido a cada distribuicao de taxa coletada."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "collected",
            "type": "u64"
          },
          {
            "name": "burned",
            "type": "u64"
          },
          {
            "name": "toReflection",
            "type": "u64"
          },
          {
            "name": "toRecipients",
            "type": "u64"
          },
          {
            "name": "reflectionIndex",
            "type": "u128"
          }
        ]
      }
    },
    {
      "name": "holderReward",
      "docs": [
        "Checkpoint de reflexao por holder (PDA [\"holder\", mint, owner])."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "indexCheckpoint",
            "type": "u128"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "reflectionClaimedEvent",
      "docs": [
        "Emitido quando um holder saca reflexao."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "holder",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "tokenBacking",
      "docs": [
        "Registro de LASTRO do token (PDA [\"backing\", mint]).",
        "Criado por `initialize_backing` — uma unica vez por mint."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "quoteMint",
            "docs": [
              "Mint da moeda de cotacao/lastro (ex.: USDC)."
            ],
            "type": "pubkey"
          },
          {
            "name": "initialPrice",
            "docs": [
              "Preco inicial em unidades-base da quote por TOKEN INTEIRO (ex.: 1_000_000 = US$1 em USDC de 6 casas)."
            ],
            "type": "u64"
          },
          {
            "name": "reserve",
            "docs": [
              "Reserva total aportada (unidades-base da quote) travada no cofre."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "tokenFeeConfig",
      "docs": [
        "Configuracao de taxa/deflacao/reflexao (PDA [\"feecfg\", mint]).",
        "Criada por `initialize_fee_config` apenas quando ha taxa."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "transferFeeBps",
            "type": "u16"
          },
          {
            "name": "deflationBurnBps",
            "docs": [
              "Fracao da taxa coletada que e queimada (bps)."
            ],
            "type": "u16"
          },
          {
            "name": "reflectionBps",
            "docs": [
              "Fracao da taxa coletada destinada a reflexao (bps)."
            ],
            "type": "u16"
          },
          {
            "name": "reflectionMinHold",
            "docs": [
              "Retencao minima (base units) para um holder sacar reflexao."
            ],
            "type": "u64"
          },
          {
            "name": "reflectionIndex",
            "docs": [
              "Indice cumulativo de recompensa por token, escalado por REFLECTION_SCALE."
            ],
            "type": "u128"
          },
          {
            "name": "reflectionDistributed",
            "docs": [
              "Total ja distribuido para reflexao (base units) — telemetria."
            ],
            "type": "u64"
          },
          {
            "name": "recipients",
            "type": {
              "vec": {
                "defined": {
                  "name": "feeRecipient"
                }
              }
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "tokenInfo",
      "docs": [
        "Registro on-chain de um token customizavel (PDA [\"info\", mint]).",
        "Sempre criado em `create_custom_token`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creator",
            "type": "pubkey"
          },
          {
            "name": "category",
            "docs": [
              "0 = cripto moeda, 1 = utility token."
            ],
            "type": "u8"
          },
          {
            "name": "isToken2022",
            "type": "bool"
          },
          {
            "name": "decimals",
            "type": "u8"
          },
          {
            "name": "initialSupply",
            "type": "u64"
          },
          {
            "name": "revokeMint",
            "type": "bool"
          },
          {
            "name": "revokeFreeze",
            "type": "bool"
          },
          {
            "name": "revokeUpdate",
            "type": "bool"
          },
          {
            "name": "transferFeeBps",
            "type": "u16"
          },
          {
            "name": "hookEnabled",
            "type": "bool"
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
