import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { Consent } from '../connect.contracts.js';

const input = z.strictObject({
  csrf: z.string().length(64),
  profile: z.enum(['first', 'second']).optional(),
});
const link = z.strictObject({ token: z.string().regex(/^[\w-]{43}$/) });
const names: Record<string, string> = {
  x: 'X',
  bluesky: 'Bluesky',
  linkedin: 'LinkedIn',
};
function local(req: FastifyRequest) {
  if (req.publicOrigin) throw new Error('Local connection only');
  const host = req.headers.host;
  if (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))
    throw new Error('Invalid local host');
  const origin = 'http://' + host;
  if (req.method === 'POST' && req.headers.origin !== origin)
    throw new Error('Invalid origin');
  const { token } = link.parse(req.params);
  return { origin, token, cookie: req.headers.cookie ?? '' };
}
function safe(reply: FastifyReply) {
  const nonce = randomBytes(18).toString('base64');
  reply
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-security-policy',
      "default-src 'none'; script-src 'nonce-" +
        nonce +
        "'; style-src 'nonce-" +
        nonce +
        "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
  return nonce;
}
function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
function page(nonce: string, content: string) {
  return `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Conectar cuenta · 2post</title><style nonce="${nonce}">body{background:#f3f5fa;color:#152039;font:17px/1.55 system-ui;margin:0}main{margin:10vh auto;padding:32px;max-width:460px;border:1px solid #dfe5ef;border-radius:20px;background:white;overflow-wrap:anywhere}b{color:#254edb}h1{line-height:1.2;font-size:28px}button,select{font:inherit;padding:10px 16px;border:1px solid #d6dce5;border-radius:9px}button{background:#2449cf;color:white;font-weight:600;cursor:pointer}button:disabled{opacity:.65}select{display:block;margin:.5em 0 1em}p{color:#40506c}</style><main><b>2post</b>${content}</main></html>`;
}
@Controller('connect')
export class ConnectController {
  constructor(private consent: Consent) {}
  @Get()
  show(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const nonce = safe(reply);
    if (!req.publicOrigin) return reply.status(404).send();
    return reply.type('text/html; charset=utf-8').send(
      page(
        nonce,
        `
<h1>Conectar cuenta</h1><p role="status" id="details">Comprobando enlace…</p>
<label id="demo" hidden>Cuenta simulada<select id="profile"><option value="first">Primera cuenta</option><option value="second">Segunda cuenta</option></select></label>
<button type="button" id="confirm" hidden>Continuar</button>
<script nonce="${nonce}">
const token=location.hash.slice(1);
history.replaceState(null,'','/connect');
const details=document.getElementById('details'), button=document.getElementById('confirm');
async function send(fields) {
  const response=await fetch('/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...fields})});
  if(!response.ok) throw Error();
  return response.json();
}
function failed(){details.textContent='Enlace inválido o caducado. Solicita otro enlace.';button.hidden=true}
send({}).then(data=>{
  const demo=data.environment==='test', name=${JSON.stringify(names)}[data.network]||data.network;
  details.textContent=[data.workspace,data.brand,data.network,data.environment].join(' · ')+(demo?'':' — '+name+' te pedirá permiso para crear publicaciones y subir imágenes.');
  document.getElementById('demo').hidden=!demo;
  button.textContent=demo?'Conectar en pruebas':'Continuar a '+name;
  button.hidden=false;
  button.onclick=()=>{button.disabled=true;send({csrf:data.csrf,profile:demo?document.getElementById('profile').value:undefined}).then(result=>location.replace(result.redirect)).catch(failed)};
}).catch(failed);
</script>`,
      ),
    );
  }
  @Post()
  async connect(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    safe(reply);
    const origin = req.publicOrigin;
    if (!origin || req.headers.origin !== origin)
      return reply.status(403).send();
    try {
      const data = z.union([link, link.extend(input.shape)]).parse(req.body);
      if ('csrf' in data) {
        const redirect = await this.consent.begin(
          { origin, token: data.token, cookie: req.headers.cookie ?? '' },
          data.csrf,
          data.profile,
        );
        return reply.status(200).send({ redirect });
      }
      const { cookie, ...view } = await this.consent.landing(
        data.token,
        origin,
      );
      return reply.status(200).header('set-cookie', cookie).send(view);
    } catch {
      return reply.status(400).send({ error: 'connection_unavailable' });
    }
  }
  @Get('callback')
  async callback(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const nonce = safe(reply);
    reply.type('text/html; charset=utf-8');
    try {
      const host = req.headers.host;
      if (
        !req.publicOrigin &&
        (!host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))
      )
        throw new Error('Invalid host');
      const origin = req.publicOrigin ?? 'http://' + host;
      const url = new URL(req.url, origin);
      if (url.origin !== origin || url.pathname !== '/connect/callback')
        throw new Error('Invalid callback');
      const outcome = await this.consent.callback(
        url,
        req.headers.cookie ?? '',
      );
      if (outcome.status === 'completed')
        return reply.send(
          page(
            nonce,
            '<h1>Cuenta conectada</h1><p>Ya puedes volver a la aplicación y cerrar esta ventana.</p>',
          ),
        );
      return reply
        .status(409)
        .send(
          page(
            nonce,
            '<h1>No se pudo conectar</h1><p>Solicita otro enlace. Código ' +
              escape(outcome.error!) +
              '</p>',
          ),
        );
    } catch {
      return reply
        .status(400)
        .send(page(nonce, '<h1>Enlace inválido o caducado</h1>'));
    }
  }
  @Get(':token')
  async open(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const nonce = safe(reply);
    reply.type('text/html; charset=utf-8');
    try {
      const { origin, token } = local(req);
      const data = await this.consent.landing(token, origin);
      const demo = data.environment === 'test';
      const name = names[data.network] ?? escape(data.network);
      return reply.header('set-cookie', data.cookie).send(
        page(
          nonce,
          `<h1>Conectar ${escape(data.network)}</h1>
 <p>Espacio · ${escape(data.workspace)}<br>Marca · ${escape(data.brand)}<br>Entorno · ${data.environment}</p>
 ${demo ? '<label>Cuenta simulada<select id="profile"><option value="first">Primera cuenta</option><option value="second">Segunda cuenta</option></select></label>' : `<p>${name} te pedirá permiso para crear publicaciones y subir imágenes. Verifica la marca antes de continuar.</p>`}
 <button type="button" id="confirm">${demo ? 'Conectar en pruebas' : 'Continuar a ' + name}</button><p id="error" role="alert"></p>
 <script nonce="${nonce}">const button=document.getElementById('confirm');button.onclick=async()=>{button.disabled=true;try{const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf:'${data.csrf}',profile:document.getElementById('profile')?.value})});if(!r.ok)throw Error();location.replace((await r.json()).redirect)}catch{document.getElementById('error').textContent='No se pudo iniciar la conexión. Solicita un enlace nuevo.'}};</script>`,
        ),
      );
    } catch {
      return reply
        .status(404)
        .send(page(nonce, '<h1>Enlace inválido o caducado</h1>'));
    }
  }
  @Post(':token')
  async begin(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    safe(reply);
    try {
      const { csrf, profile } = input.parse(req.body);
      const redirect = await this.consent.begin(local(req), csrf, profile);
      return reply.status(200).send({ redirect });
    } catch {
      return reply.status(400).send({ error: 'connection_unavailable' });
    }
  }
}
