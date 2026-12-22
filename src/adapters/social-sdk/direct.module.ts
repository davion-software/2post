import { AppConfig } from '../../config/environment.js';
import { BlueskyClient } from './bluesky.js';
import { Module } from '@nestjs/common';

// Cargar los módulos ESM no construye clientes ni resuelve credenciales sociales.
export async function loadDirectSdk() {
  const [
    { createSocial, connectedAccountRef },
    { x },
    { bluesky },
    { linkedin },
    oauth,
  ] = await Promise.all([
    import('@opencoredev/social-sdk'),
    import('@opencoredev/social-sdk/x'),
    import('@opencoredev/social-sdk/bluesky'),
    import('@opencoredev/social-sdk/linkedin'),
    import('@opencoredev/social-sdk/server'),
  ]);
  return { createSocial, connectedAccountRef, x, bluesky, linkedin, oauth };
}

export type DirectSdk = Awaited<ReturnType<typeof loadDirectSdk>>;
export const DIRECT_SDK = Symbol('DIRECT_SDK');

@Module({
  providers: [
    {
      provide: BlueskyClient,
      inject: [DIRECT_SDK, AppConfig],
      useFactory: (sdk: DirectSdk, config: AppConfig) => {
        const {
          BLUESKY_ENABLED,
          PUBLIC_ORIGIN,
          BLUESKY_PILOT_ORIGIN,
          SOCIAL_CREDENTIAL_KEY: key,
        } = config.values;
        const origin = BLUESKY_ENABLED ? PUBLIC_ORIGIN : BLUESKY_PILOT_ORIGIN;
        return origin && key ? new BlueskyClient(sdk, origin, key) : null;
      },
    },
    { provide: DIRECT_SDK, useFactory: loadDirectSdk },
  ],
  exports: [DIRECT_SDK, BlueskyClient],
})
export class DirectSdkModule {}
