export type BrowserInput = { origin: string; cookie: string; token: string };
export abstract class Consent {
  abstract landing(
    token: string,
    origin: string,
  ): Promise<{
    workspace: string;
    brand: string;
    network: string;
    environment: string;
    csrf: string;
    cookie: string;
  }>;
  abstract begin(
    input: BrowserInput,
    csrf: string,
    profile?: string,
  ): Promise<string>;
  abstract callback(
    url: URL,
    cookie: string,
  ): Promise<{ status: string; error?: string }>;
}
