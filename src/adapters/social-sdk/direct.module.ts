import { AppConfig } from '../../config/environment.js';
import { BlueskyClient } from './bluesky.js';
import { LinkedInClient } from './linkedin.js';
import { XClient } from './x.js';
import { SocialClients, type SocialClient } from './client.js';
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
          BLUESKY_CLIENT_KEY,
          SOCIAL_CREDENTIAL_KEY: key,
        } = config.values;
        const origin = BLUESKY_ENABLED ? PUBLIC_ORIGIN : BLUESKY_PILOT_ORIGIN;
        const clientKey = BLUESKY_ENABLED ? BLUESKY_CLIENT_KEY : undefined;
        return origin && key
          ? new BlueskyClient(sdk, origin, key, clientKey)
          : null;
      },
    },
    {
      provide: LinkedInClient,
      inject: [DIRECT_SDK, AppConfig],
      useFactory: (sdk: DirectSdk, config: AppConfig) => {
        const {
          LINKEDIN_ENABLED,
          PUBLIC_ORIGIN,
          LINKEDIN_PILOT_ORIGIN,
          LINKEDIN_CLIENT_ID: clientId,
          LINKEDIN_CLIENT_SECRET: clientSecret,
          SOCIAL_CREDENTIAL_KEY: key,
        } = config.values;
        const origin = LINKEDIN_ENABLED ? PUBLIC_ORIGIN : LINKEDIN_PILOT_ORIGIN;
        return origin && key && clientId && clientSecret
          ? new LinkedInClient(sdk, origin, key, { clientId, clientSecret })
          : null;
      },
    },
    {
      provide: XClient,
      inject: [DIRECT_SDK, AppConfig],
      useFactory: (sdk: DirectSdk, config: AppConfig) => {
        const {
          X_ENABLED,
          PUBLIC_ORIGIN,
          X_PILOT_ORIGIN,
          X_CLIENT_ID: clientId,
          X_CLIENT_SECRET: clientSecret,
          SOCIAL_CREDENTIAL_KEY: key,
        } = config.values;
        const origin = X_ENABLED ? PUBLIC_ORIGIN : X_PILOT_ORIGIN;
        return origin && key && clientId && clientSecret
          ? new XClient(sdk, origin, key, { clientId, clientSecret })
          : null;
      },
    },
    {
      provide: SocialClients,
      inject: [XClient, BlueskyClient, LinkedInClient],
      useFactory: (...clients: (SocialClient | null)[]) =>
        new SocialClients(clients),
    },
    { provide: DIRECT_SDK, useFactory: loadDirectSdk },
  ],
  exports: [DIRECT_SDK, BlueskyClient, LinkedInClient, XClient, SocialClients],
})
export class DirectSdkModule {}
