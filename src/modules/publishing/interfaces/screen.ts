export function screen(nonce: string) {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Revisión de publicación · 2post</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;color:#13292c;background:#f5f6f3;font:16px/1.55 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:32px 20px}header,.actions{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}header{padding-bottom:24px;border-bottom:1px solid #d2dcd7}b{font-size:25px;letter-spacing:-1.6px}small{font-size:13px;color:#405857}h1{font-size:clamp(26px,6vw,36px);line-height:1.15;letter-spacing:-.04em;margin:32px 0 10px}article{background:white;border:1px solid #d7dfdb;border-radius:14px;padding:20px;margin:16px 0}h2{font-size:18px;margin:0}h3{font-size:15px;margin:20px 0 0}p{overflow-wrap:anywhere}article img{max-width:100%;height:auto;display:block;margin:12px 0}article p{white-space:pre-wrap}button,input,textarea{font:inherit;border:1px solid #bbc9c4;border-radius:9px;padding:11px 16px}button{background:#075c52;color:white;border:0;cursor:pointer;font-weight:600}button:disabled{opacity:.5}textarea,input{display:block;width:100%;margin:8px 0 16px;background:white}#reject{background:#fce2dc;color:#922f1c}details{margin-top:34px}summary{cursor:pointer}#message{font-weight:600}small{overflow-wrap:anywhere}button:focus-visible{outline:3px solid #e7a73d;outline-offset:4px}
</style></head><body><main>
<header><b>2post</b><small id="environment">Revisión humana</small></header>
<h1 id="title">Revisar publicación</h1>
<p id="intro">Usa tu llave de acceso para consultar el contenido. Al final podrás aprobar o rechazar todos los destinos juntos.</p>
<button id="view">Ver solicitud</button>
<section id="cards"></section>
<section id="decision" hidden><label for="reason">Motivo del rechazo</label><textarea id="reason" rows="2" maxlength="500" placeholder="Solo si rechazas el envío"></textarea>
<div class="actions"><button id="reject">Rechazar lote</button><button id="approve">Aprobar lote</button></div></section>
<p role="status" id="message"></p>
<details id="setup"><summary>Registrar una llave de acceso</summary>
<p>Abre la dirección de registro recibida del operador e introduce el código de un solo uso.</p>
<label for="ticket">Código de registro</label><input id="ticket" type="password" autocomplete="off"><button id="enroll">Registrar llave</button></details>
</main>
<script nonce="${nonce}">
const el=id=>document.getElementById(id);
let ticket;
function line(card,tag,value){const n=document.createElement(tag);n.textContent=value;card.append(n)}
async function post(input){
 const response=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 if(!response.ok)throw Error('No se pudo verificar la solicitud. Comprueba la llave, la vigencia y el estado del lote.');
 return response.json();
}
function show(data){
 if(!['test','live'].includes(data.environment))throw Error('Entorno desconocido');
 el('environment').textContent=data.environment==='live'?'Entorno live · Cambios y publicaciones reales':'Entorno de prueba · Sin envío real';
 ticket=data.ticket;
 el('title').textContent=data.brand;
 el('intro').textContent='Marca '+data.brandId+' · Versión '+data.postVersion+' · Revisa los '+data.targets.length+' destinos antes de decidir.';
 if(data.publicationId){
 const retry=data.operation==='retry_publication';
 const action=retry?'Reintentar ahora':data.operation==='cancel_publication'?'Cancelar':'Reprogramar';
 el('intro').textContent=action+' · '+data.publicationId+(retry?'':' · El envío anterior sigue vigente hasta confirmar el cambio.');
 }
 el('view').hidden=true;el('setup').hidden=true;el('cards').replaceChildren();
 for(const t of data.targets){
 const card=document.createElement('article');line(card,'h2',t.accountName+' · '+t.network);
 line(card,'small',t.accountId);line(card,'p',t.content.text);
 if(t.image){
 const picture=document.createElement('img');
 const draw=(image,node,title)=>{
 if(title)line(card,'h3',title);
 node.src=data.images[image.sha256];
 card.append(node);
 line(card,'small',image.width+' × '+image.height+' · '+image.mimeType+' · '+image.bytes+' bytes');
 };
 picture.alt=t.content.media[0].altText||'';
 if(t.imageSource){
 line(card,'p','Esta imagen es una variante preparada a partir de otra. Compara las dos. Al aprobar aceptas los cambios.');
 const before=document.createElement('img');
 before.alt='Imagen de partida';
 draw(t.imageSource,before,'Imagen de partida · No se envía');
 }
 draw(t.image,picture,t.imageSource?'Variante · Se enviará esta':'');
 const resized=t.warnings.find(w=>w.code==='media_resized');
 if(resized)line(card,'p','Imagen reducida para '+t.network+' · Antes '+resized.from.width+' × '+resized.from.height);
 line(card,'p',picture.alt?'Texto alternativo · '+picture.alt:'Sin texto alternativo');
 }
 const ending=t.warnings.find(w=>w.code==='account_access_expires');
 if(ending)line(card,'p','La cuenta perderá el acceso antes de esta hora, el '+new Date(ending.accessExpiresAt).toLocaleString('es',{timeZone:t.timeZone||'UTC'})+'. Reconéctala para que el envío no falle.');
 if(t.network==='x')line(card,'small',t.xChargeMicros?'Coste en X · USD '+(t.xChargeMicros/1000000).toFixed(2):'Simulación de X · USD '+(t.simulatedXChargeMicros/1000000).toFixed(2)+' · Cargo real USD 0,00');
 const zone=t.timeZone||'UTC';
 line(card,'strong',data.operation==='cancel_publication'?'Cancelar este envío':t.scheduledAt?new Date(t.scheduledAt).toLocaleString('es',{timeZone:zone})+' · '+zone:'Inmediato al aprobar');
 if(t.scheduledAt)line(card,'p',t.scheduledAtOriginal+' · '+t.scheduledAt);
 el('cards').append(card);
 }
 el('decision').hidden=false;
}
async function act(purpose){
 const reason=el('reason').value.trim();
 if(purpose==='rejected'&&!reason){el('message').textContent='Indica el motivo del rechazo.';el('reason').focus();return}
 const enroll=purpose==='enroll';
 const body={purpose,ticket:enroll?el('ticket').value.trim():ticket,reason:purpose==='rejected'?reason:undefined};
 const buttons=document.querySelectorAll('button');
 buttons.forEach(b=>b.disabled=true);el('message').textContent='';
 try{
 const {options}=await post(body);
 const credential=enroll?await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)}):await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)});
 const data=await post({...body,challenge:options.challenge,proof:credential.toJSON()});
 if(purpose==='view'){show(data);return}
 el('decision').hidden=true;el('view').hidden=true;el('setup').hidden=true;el('ticket').value='';el('intro').textContent='';
 el('title').textContent=enroll?'Llave registrada':({approved:'Lote aprobado',rejected:'Lote rechazado',expired:'La solicitud caducó',invalidated:'La solicitud ya no es válida'})[data.status]||'Revisión cerrada';
 }catch(e){el('message').textContent=e.name==='NotAllowedError'?'Verificación cancelada.':e.message}
 finally{buttons.forEach(b=>b.disabled=false)}
}
for(const [id,purpose] of Object.entries({enroll:'enroll',view:'view',approve:'approved',reject:'rejected'}))el(id).onclick=()=>act(purpose);
</script></body></html>`;
}
