import {NativeModules} from 'react-native';
import jose from 'node-jose';
import type {Es256Signer} from './dtcPresentation';

/**
 * The phone's key for signing passport presentations: ES256 in the Android Keystore (secure
 * hardware where the phone has it), used only for this. Its public key is kept next to it so
 * the JWK can be put in each presentation. No biometric prompt: the share screen already asks
 * for consent, and the key proves freshness, not identity.
 */
const ALIAS = 'DTC_PRESENTATION_ES256';
const PUBLIC_KEY = 'DTC_PRESENTATION_ES256_PUBLIC';

const {RNSecureKeystoreModule} = NativeModules;

async function publicKeyPem(): Promise<string> {
  if (RNSecureKeystoreModule.hasAlias(ALIAS)) {
    const stored = await RNSecureKeystoreModule.getData(PUBLIC_KEY).catch(
      () => null,
    );
    const pem = Array.isArray(stored) ? stored[0] : stored;
    if (typeof pem === 'string' && pem.includes('PUBLIC KEY')) {
      return pem;
    }
  }
  const pem: string = RNSecureKeystoreModule.generateKeyPair(
    'ES256',
    ALIAS,
    false,
    0,
  );
  await RNSecureKeystoreModule.storeData(PUBLIC_KEY, pem);
  return pem;
}

export async function deviceSigner(): Promise<Es256Signer> {
  const key = (await jose.JWK.asKey(await publicKeyPem(), 'pem')).toJSON() as {
    kty: string;
    crv: string;
    x: string;
    y: string;
  };
  return {
    publicJwk: async () => ({kty: key.kty, crv: key.crv, x: key.x, y: key.y}),
    signDer: (input: string) =>
      RNSecureKeystoreModule.sign('ES256', ALIAS, input),
  };
}
