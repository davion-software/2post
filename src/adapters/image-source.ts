import { PublicEgress } from './public-egress.js';
import {
  fail,
  maxImageBytes,
  PublishingError,
} from '../modules/publishing/publishing.contracts.js';

const maxRedirects = 3;
const redirects = new Set([301, 302, 303, 307, 308]);

// Descarga una imagen pública. Los errores no incluyen la URL: puede llevar una firma.
export class ImageSource extends PublicEgress {
  protected refuse(reason: 'not_allowed' | 'dns'): never {
    return reason === 'dns'
      ? fail('media_fetch_failed', 422, { reason })
      : fail('media_url_not_allowed');
  }
  async download(source: string, timeoutMs = 10000): Promise<Buffer> {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      let target = source;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const result = await this.get(target, signal);
        if (Buffer.isBuffer(result)) return result;
        target = result.location;
      }
      return fail('media_fetch_failed', 422, { reason: 'redirects' });
    } catch (error) {
      if (signal.aborted)
        fail('media_fetch_failed', 422, { reason: 'timeout' });
      if (error instanceof PublishingError) throw error;
      return fail('media_fetch_failed', 422, { reason: 'connection' });
    }
  }
  private async get(source: string, signal: AbortSignal) {
    const destination = await this.destination(source, signal);
    const { url } = destination;
    return new Promise<Buffer | { location: string }>((resolve, reject) => {
      const req = this.request(
        {
          ...this.connection(destination, signal),
          method: 'GET',
          headers: {
            host: url.host,
            'user-agent': '2post-image-import/1.0',
            accept: 'image/jpeg, image/png, image/webp',
            'accept-encoding': 'identity',
          },
        },
        (res) => {
          const stop = (error: Error) => {
            reject(error);
            res.destroy();
          };
          res.on('error', reject);
          const status = res.statusCode ?? 0;
          const { location } = res.headers;
          if (redirects.has(status) && location) {
            res.destroy();
            // Una redirección ilegible se rechaza en el salto siguiente, como cualquier otra dirección.
            const next = URL.canParse(location, url)
              ? new URL(location, url)
              : undefined;
            if (next) next.hash = '';
            resolve({ location: next?.href ?? '' });
            return;
          }
          if (status !== 200) {
            stop(
              new PublishingError(422, 'media_fetch_failed', {
                reason: 'status',
                status,
              }),
            );
            return;
          }
          const large = () => stop(new PublishingError(413, 'media_too_large'));
          if (Number(res.headers['content-length']) > maxImageBytes) {
            large();
            return;
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > maxImageBytes) large();
            else chunks.push(chunk);
          });
          res.on('end', () => resolve(Buffer.concat(chunks)));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }
}
export const imageSource = new ImageSource();
