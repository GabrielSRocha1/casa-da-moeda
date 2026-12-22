/**
 * Assinador de assertivas OAuth para o Kiryat Ident. Fica em scripts/ (borda de configuração) de propósito: é o único
 * ponto do Scan que carrega a credencial de serviço. A biblioteca em src/ recebe só o assinador e nunca vê a chave.
 * A credencial é de LEITURA do registro de identidade; não é chave de carteira e não assina nada na blockchain.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import type { AssertionSigner } from '../src/index.ts';

export function identSigner(pem: string): AssertionSigner {
  const key = createPrivateKey(pem.replace(/\\n/g, '\n'));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('a chave do cliente do Kiryat Ident deve ser Ed25519');
  const keyId = 'kkey_' + createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 24);
  return { keyId, signAssertion: (input) => sign(null, Buffer.from(input), key).toString('base64url') };
}
