import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

function sha(input: string | Buffer) {
  return createHash('sha256').update(input).digest();
}
// Autenticador efímero de prueba. El servidor ejecuta el verificador WebAuthn normal.
export function passkey(origin = 'http://localhost:3000') {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = randomBytes(32);
  const id = raw.toString('base64url');
  const credential = {
    id,
    rawId: id,
    type: 'public-key',
    clientExtensionResults: {},
  };
  function data(challenge: string, type: string) {
    return Buffer.from(
      JSON.stringify({
        challenge,
        type,
        origin,
        crossOrigin: false,
      }),
    );
  }
  function auth(flags: number) {
    return Buffer.concat([
      sha(new URL(origin).hostname),
      Buffer.from([flags, 0, 0, 0, 0]),
    ]);
  }
  return {
    register(challenge: string) {
      const cose = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x!, 'base64url')],
          [-3, Buffer.from(jwk.y!, 'base64url')],
        ]),
      );
      const authData = Buffer.concat([
        auth(69),
        Buffer.alloc(16),
        Buffer.from([0, 32]),
        raw,
        cose,
      ]);
      const attestationObject = Buffer.from(
        isoCBOR.encode(
          new Map<string, string | Uint8Array | Map<string, string>>([
            ['fmt', 'none'],
            ['attStmt', new Map<string, string>()],
            ['authData', authData],
          ]),
        ),
      ).toString('base64url');
      return {
        ...credential,
        response: {
          attestationObject,
          clientDataJSON: data(challenge, 'webauthn.create').toString(
            'base64url',
          ),
          transports: ['internal'],
        },
      };
    },
    verify(challenge: string, verified = true) {
      const client = data(challenge, 'webauthn.get');
      const bytes = auth(verified ? 5 : 1);
      const signature = sign(
        'sha256',
        Buffer.concat([bytes, sha(client)]),
        privateKey,
      );
      return {
        ...credential,
        response: {
          authenticatorData: bytes.toString('base64url'),
          clientDataJSON: client.toString('base64url'),
          signature: signature.toString('base64url'),
        },
      };
    },
  };
}
