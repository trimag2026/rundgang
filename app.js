'use strict';
/* Rundgang: Häuser fotografieren, besprechen, automatisch sichern.
   Alles bleibt auf dem Gerät: Datenbank im Browser + Handy-Ordner oder ZIP-Pakete. */
const PAKET_AB=10, PAKET_SOFORT=20, PAKET_MAX=300*1024*1024;
const ART={
  haus:{hausnummer:'Hausnummer',front:'Ganze Front',schraeg:'Schräg von der Seite',detail:'Besonderheit'},
  laden:{schild:'Front mit Schild',zeiten:'Öffnungszeiten, Angebot'},
  umgebung:{strasse:'Blick in die Straße',kreuzung:'Kreuzung, Ecke',gegenueber:'Gegenüberliegende Seite',luecke:'Lücke, Hof, Durchgang',platz:'Platz, Grün, Bäume',sonstiges:'Sonstiges'}
};
const HILFE={hausnummer:'Oder Klingelschild',front:'Von gegenüber, mit Dach',schraeg:'Ganzes Haus',detail:'Tür, Giebel, Stuck, Balkon'};
const PFLICHT=['hausnummer','front','schraeg'];
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const zwei=n=>String(n).padStart(2,'0'), drei=n=>String(n).padStart(3,'0');
const stempel=(d=new Date())=>`${d.getFullYear()}-${zwei(d.getMonth()+1)}-${zwei(d.getDate())}_${zwei(d.getHours())}${zwei(d.getMinutes())}${zwei(d.getSeconds())}`;
const sauber=s=>s.toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');

/* ---------- Datenbank ---------- */
let db;
const dbAuf=()=>new Promise((ok,nein)=>{const r=indexedDB.open('rundgang',1);
  r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('kv');for(const s of['eintraege','medien'])d.createObjectStore(s,{keyPath:'id'});d.createObjectStore('blobs')};
  r.onsuccess=()=>ok(r.result);r.onerror=()=>nein(r.error)});
const tx=(stores,modus,fn)=>new Promise((ok,nein)=>{const t=db.transaction(stores,modus);let a;t.oncomplete=()=>ok(a&&'result'in a?a.result:undefined);t.onerror=t.onabort=()=>nein(t.error||new Error('Speichern abgebrochen'));a=fn(t)});
const kvLies=k=>tx('kv','readonly',t=>t.objectStore('kv').get(k));
const kvSetz=(k,v)=>tx('kv','readwrite',t=>t.objectStore('kv').put(v,k));
const alle=s=>tx(s,'readonly',t=>t.objectStore(s).getAll());
const blobLies=id=>tx('blobs','readonly',t=>t.objectStore('blobs').get(id));
const setzE=e=>tx('eintraege','readwrite',t=>t.objectStore('eintraege').put(e));
const setzM=m=>tx('medien','readwrite',t=>t.objectStore('medien').put(m));

/* ---------- Zustand ---------- */
let G={lauf:null,abschnitte:[],zaehler:{haus:0,umgebung:0},paket:0,geloescht:[],geaendert:false}; // Grunddaten
let E=[],M=[];              // Einträge, Medien
let A={name:'start'};       // Ansicht
let ordner=null,ordnerStatus='keiner',ordnerFehler=localStorage.getItem('ordnerFehler')||''; // keiner | fragen | bereit | fehler
let formular={strasse:'Bölschestraße',seite:'Westseite',richtung:'nach Norden'};
let position=null,installFrage=null,urls=[];
const kannOrdner=()=>'showDirectoryPicker'in window;
const setzG=()=>kvSetz('grund',G);
const eintrag=id=>E.find(e=>e.id===id);
const medien=(eid,f=()=>true)=>M.filter(m=>m.eintrag===eid&&f(m)).sort((a,b)=>a.nr-b.nr);
const sortiert=ab=>E.filter(e=>e.abschnitt===ab).sort((a,b)=>a.pos-b.pos);
const offen=()=>M.filter(m=>!m.gesichert);
const leer=e=>!e.nr&&!e.name&&!e.notiz&&!e.laeden.length&&!medien(e.id).length;
const titel=e=>e.typ==='haus'?(e.nr?'Haus Nr. '+e.nr:e.name||'Haus ohne Nummer'):(e.name||'Umgebung');
const tauschFuer=e=>e.typ==='haus'?ART.haus:ART.umgebung;

let meldeUhr;
function melde(t,fehler){const m=$('#meldung');m.textContent=t;m.className='an'+(fehler?' fehler':'');clearTimeout(meldeUhr);meldeUhr=setTimeout(()=>m.className='',fehler?6500:2600)}
function speicherFehler(f){console.error(f);melde(f&&f.name==='QuotaExceededError'?'Der Handyspeicher ist voll. Dieses Foto oder diese Aufnahme wurde nicht gespeichert.':'Das konnte nicht gespeichert werden. Bitte noch einmal versuchen.',true)}

/* ---------- Texte sichern (verzögert beim Tippen) ---------- */
let textUhr;const textOffen=new Map();
function merkeText(art,obj){textOffen.set(obj.id,[art,obj]);clearTimeout(textUhr);textUhr=setTimeout(texteWeg,400)}
async function texteWeg(){clearTimeout(textUhr);const l=[...textOffen.values()];textOffen.clear();if(!l.length)return;
  try{for(const[a,o]of l)await(a==='e'?setzE(o):setzM(o));await geaendert()}catch(f){speicherFehler(f)}}
let uebersichtUhr;
async function geaendert(){G.geaendert=true;await setzG();clearTimeout(uebersichtUhr);uebersichtUhr=setTimeout(()=>{if(ordnerStatus==='bereit')sichern()},1500)}

/* ---------- Fotos und Töne aufnehmen ---------- */
const CRC=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0}return t})();
function crc32(b){let c=0xffffffff;for(let i=0;i<b.length;i++)c=CRC[(c^b[i])&255]^(c>>>8);return(c^0xffffffff)>>>0}

async function vorschau(blob){try{const b=await createImageBitmap(blob,{resizeWidth:300,resizeQuality:'medium'});
  const c=document.createElement('canvas');c.width=b.width;c.height=b.height;c.getContext('2d').drawImage(b,0,0);const quer=b.width>b.height;b.close();
  return{bild:c.toDataURL('image/jpeg',.72),quer}}catch{return{bild:'',quer:null}}}

async function legeAb(datei,z){ // z: {eintrag,art,laden,foto,kind,dauer}
  const e=eintrag(z.eintrag);if(!e)throw new Error('Eintrag fehlt');
  const bytes=new Uint8Array(await datei.arrayBuffer());if(!bytes.length)throw new Error('leere Datei');
  const typ=datei.type||(z.kind==='foto'?'image/jpeg':'audio/webm');
  const blob=new Blob([bytes],{type:typ});
  const v=z.kind==='foto'?await vorschau(blob):{};
  const nr=e.zaehler=(e.zaehler||0)+1;
  const ladenNr=z.laden?e.laeden.findIndex(l=>l.id===z.laden)+1:0;
  const endung=z.kind==='foto'?({'image/png':'png','image/webp':'webp','image/heic':'heic'}[typ]||'jpg'):(typ.includes('mp4')?'m4a':typ.includes('ogg')?'ogg':'webm');
  const zuFoto=z.foto&&M.find(m=>m.id===z.foto);
  const teil=(ladenNr?`laden${ladenNr}-`:'')+(z.kind==='foto'?sauber(z.art):zuFoto?'ton-zu-foto-'+zwei(zuFoto.nr):'ton');
  const m={id:`${e.id}_${zwei(nr)}`,eintrag:e.id,nr,kind:z.kind,art:z.art||null,laden:z.laden||null,foto:z.foto||null,notiz:'',
    datei:`${e.id}_${zwei(nr)}_${teil}.${endung}`,groesse:bytes.length,crc:crc32(bytes),zeit:new Date(z.zeit||Date.now()).toISOString(),dauer:z.dauer||null,
    gps:z.ohneGps?null:gpsJetzt(),bild:v.bild||'',quer:v.quer??null,gesichert:null};
  try{await tx(['eintraege','medien','blobs'],'readwrite',t=>{t.objectStore('eintraege').put(e);t.objectStore('medien').put(m);t.objectStore('blobs').put(blob,m.id)})}
  catch(f){e.zaehler=nr-1;throw f}
  M.push(m);await geaendert();return m}

function gpsJetzt(){return position&&Date.now()-position.t<30000?{lat:position.lat,lon:position.lon,genauigkeit_m:position.g}:null}
let gpsUhr=null;
function gpsAn(){if(gpsUhr!==null||!navigator.geolocation)return;gpsUhr=navigator.geolocation.watchPosition(p=>position={lat:p.coords.latitude,lon:p.coords.longitude,g:Math.round(p.coords.accuracy),t:Date.now()},()=>{},{enableHighAccuracy:true,maximumAge:10000})}
function gpsAus(){if(gpsUhr!==null){navigator.geolocation.clearWatch(gpsUhr);gpsUhr=null}}

let ziel=null;
function kameraAuf(z){ziel=z;localStorage.setItem('kameraOffen',JSON.stringify(z));texteWeg();$('#kamera').value='';$('#kamera').click()}
function galerieAuf(z){ziel=z;$('#galerie').value='';$('#galerie').click()}
$('#kamera').addEventListener('cancel',()=>localStorage.removeItem('kameraOffen'));
$('#kamera').addEventListener('change',ev=>nimmFotos([...ev.target.files],false));
$('#galerie').addEventListener('change',ev=>nimmFotos([...ev.target.files].sort((a,b)=>a.lastModified-b.lastModified),true));
let nimmt=Promise.resolve();
function nimmFotos(liste,ausGalerie){const z=ziel;if(!liste.length||!z)return;melde('Foto wird gespeichert …');
  nimmt=nimmt.then(async()=>{let n=0;
    try{for(const f of liste){const m=await legeAb(f,{...z,kind:'foto',ohneGps:ausGalerie,zeit:ausGalerie?f.lastModified:0});n++;if(m.quer)melde('Gespeichert. Hinweis: Das Foto ist quer.')
        else melde(n>1?`${n} Fotos gespeichert`:'Foto gespeichert')}}
    catch(f){speicherFehler(f)}
    localStorage.removeItem('kameraOffen');zeichne();
    if(ordnerStatus==='bereit')sichern();else if(offen().filter(m=>m.kind==='foto').length>=PAKET_SOFORT)sichern();
  })}

/* ---------- Sprechen ---------- */
let auf=null;
async function sprich(z){if(auf)return;auf={};let strom;
  try{strom=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:true,autoGainControl:true}})}
  catch{auf=null;return melde('Kein Zugriff aufs Mikrofon. Bitte in Chrome für diese Seite erlauben.',true)}
  const typ=['audio/webm;codecs=opus','audio/mp4','audio/ogg'].find(t=>MediaRecorder.isTypeSupported(t));
  const rec=new MediaRecorder(strom,{...(typ&&{mimeType:typ}),audioBitsPerSecond:48000}),stuecke=[];
  auf={rec,strom,start:Date.now(),verwerfen:false};const ich=auf;
  rec.ondataavailable=e=>e.data.size&&stuecke.push(e.data);
  rec.onstop=async()=>{clearInterval(ich.uhr);strom.getTracks().forEach(t=>t.stop());ich.ctx?.close();ich.wach?.release?.().catch(()=>{});$('#aufnahme').hidden=true;auf=null;
    if(ich.verwerfen)return melde('Aufnahme verworfen');
    try{await legeAb(new Blob(stuecke,{type:(rec.mimeType||typ||'audio/webm').split(';')[0]}),{...z,kind:'ton',dauer:Math.round((Date.now()-ich.start)/1000)});melde('Aufnahme gespeichert')}catch(f){speicherFehler(f)}
    zeichne();if(ordnerStatus==='bereit')sichern()};
  rec.start(1000);
  $('#aufnahme').innerHTML=`<div>${esc(z.text||'')}</div><div class="zeit">0:00</div><div class="pegel"><i></i></div><button class="verw" data-a="verwerfen">Verwerfen</button><button class="fertig" data-a="fertig">Fertig</button>`;
  $('#meldung').className='';$('#aufnahme').hidden=false;$('#aufnahme .fertig').focus();
  navigator.wakeLock?.request('screen').then(w=>auf===ich?ich.wach=w:w.release()).catch(()=>{});
  let an=null,buf;try{ich.ctx=new AudioContext();an=ich.ctx.createAnalyser();an.fftSize=512;buf=new Uint8Array(512);ich.ctx.createMediaStreamSource(strom).connect(an)}catch{an=null}
  ich.uhr=setInterval(()=>{const s=Math.floor((Date.now()-ich.start)/1000);$('#aufnahme .zeit').textContent=`${Math.floor(s/60)}:${zwei(s%60)}`;
    if(an){an.getByteTimeDomainData(buf);let h=0;for(const x of buf)h=Math.max(h,Math.abs(x-128));$('#aufnahme .pegel i').style.transform=`scaleX(${Math.min(1,h/70)})`}},120)}
function sprichEnde(verwerfen){if(auf?.rec&&auf.rec.state!=='inactive'){auf.verwerfen=verwerfen;auf.rec.stop()}}

/* ---------- Übersicht für die Auswertung ---------- */
function uebersicht(){
  const ton=(e,f)=>medien(e.id,m=>m.kind==='ton'&&f(m)).map(m=>({datei:`${e.id}/${m.datei}`,sekunden:m.dauer,zeit:m.zeit}));
  const foto=(e,f)=>medien(e.id,m=>m.kind==='foto'&&f(m)).map(m=>({datei:`${e.id}/${m.datei}`,art:m.art,bezeichnung:({...ART.haus,...ART.laden,...ART.umgebung})[m.art]||m.art,notiz:m.notiz,sprachnotizen:ton(e,t=>t.foto===m.id),zeit:m.zeit,quer:m.quer,gps:m.gps}));
  return{format:'rundgang-1',rundgang:G.lauf,stand:new Date().toISOString(),
    hinweis:'Reihenfolge der Einträge = Laufreihenfolge auf der Straße. "art" gilt, nicht der Dateiname (kann nachträglich geändert sein). GPS ist ungenau.',
    abschnitte:G.abschnitte.map(a=>{const l=sortiert(a.id);return{strasse:a.strasse,seite:a.seite,richtung:a.richtung,begonnen:a.begonnen,
      eintraege:l.filter(e=>!leer(e)).map((e,i,li)=>{const nachbar=(s)=>{for(let k=i+s;li[k];k+=s)if(li[k].typ==='haus')return{id:li[k].id,hausnummer:li[k].nr,name:li[k].name};return null};
        const d={platz:i+1,id:e.id,typ:e.typ,hausnummer:e.nr||'',name:e.name||'',notiz:e.notiz||'',sprachnotizen:ton(e,m=>!m.laden&&!m.foto),fotos:foto(e,m=>!m.laden)};
        if(e.typ==='haus')d.laeden=e.laeden.filter(x=>x.name||x.notiz||medien(e.id,m=>m.laden===x.id).length).map(x=>({name:x.name,notiz:x.notiz,sprachnotizen:ton(e,m=>m.laden===x.id&&!m.foto),fotos:foto(e,m=>m.laden===x.id)}));
        d.haus_davor=nachbar(-1);d.haus_danach=nachbar(1);return d})}}),
    geloescht:G.geloescht,
    sicherung:{ordner_moeglich:kannOrdner(),ordner_status:ordnerStatus,ordner_fehler:ordnerFehler,browser:navigator.userAgent}}}
function alsText(u){let t=`# ${u.rundgang}\nStand ${u.stand}\n`;const fl=(l,ein='')=>l.map(f=>`${ein}- Foto ${f.bezeichnung}: ${f.datei}${f.notiz?' ('+f.notiz+')':''}\n${f.sprachnotizen.map(s=>`${ein}  - Ton: ${s.datei}\n`).join('')}`).join('');const tl=(l,ein='')=>l.map(s=>`${ein}- Ton: ${s.datei} (${s.sekunden??'?'} s)\n`).join('');
  for(const a of u.abschnitte){t+=`\n## ${a.strasse}, ${a.seite}, ${a.richtung}\n`;for(const e of a.eintraege){t+=`\n### ${e.platz}. ${e.typ==='haus'?'Haus '+(e.hausnummer||'ohne Nummer'):'Umgebung'}${e.name?', '+e.name:''} [${e.id}]\n${e.notiz?e.notiz+'\n':''}${tl(e.sprachnotizen)}${fl(e.fotos)}`;for(const l of e.laeden||[])t+=`- Laden: ${l.name||'ohne Namen'}${l.notiz?' ('+l.notiz+')':''}\n${tl(l.sprachnotizen,'  ')}${fl(l.fotos,'  ')}`}}return t}

/* ---------- Sichern: Ordner zuerst, sonst Pakete ---------- */
async function schreib(dir,name,inhalt){const h=await dir.getFileHandle(name,{create:true});const w=await h.createWritable();
  try{await w.write(inhalt);await w.close()}catch(f){try{await w.abort()}catch{}throw f}
  const soll=inhalt.size,ist=(await h.getFile()).size;if(ist!==soll)throw new Error(`${name}: ${ist} statt ${soll} Bytes`)}
let laeuft=null,nochmal=false;
function sichern(opt={}){if(laeuft){nochmal=true;return opt.paket?laeuft.then(()=>sichern(opt)):laeuft}
  laeuft=(async()=>{try{do{nochmal=false;await sichernEinmal(opt)}while(nochmal&&ordnerStatus==='bereit')}catch(f){console.error(f);melde('Die Sicherung hat nicht geklappt. Deine Daten sind weiter in der App.',true)}finally{laeuft=null;status()}})();status();return laeuft}
async function sichernEinmal(opt){
  await texteWeg();
  if(ordnerStatus==='bereit'&&!opt.paket){
    try{const wurzel=await ordner.getDirectoryHandle(G.lauf,{create:true});
      for(const m of offen()){const b=await blobLies(m.id);if(!b)continue;await schreib(await wurzel.getDirectoryHandle(m.eintrag,{create:true}),m.datei,b);
        if(!M.includes(m)){await(await wurzel.getDirectoryHandle(m.eintrag)).removeEntry(m.datei).catch(()=>{});continue}
        m.gesichert='ordner';await setzM(m);status()}
      if(G.geaendert){G.geaendert=false;const u=uebersicht();
        try{for(const n of['uebersicht.json','uebersicht-kopie.json'])await schreib(wurzel,n,new Blob([JSON.stringify(u,null,1)]));await schreib(wurzel,'UEBERSICHT.md',new Blob([alsText(u)]))}catch(f){G.geaendert=true;throw f}
        await setzG()}
      ordnerFehler='';return}
    catch(f){console.error(f);ordnerStatus=f.name==='NotAllowedError'?'fragen':'fehler';ordnerFehler=`${f.name}: ${f.message||f}`;
      melde('Der Handy-Ordner ist nicht erreichbar. Ich lege stattdessen ZIP-Pakete ab.',true);if(A.name!=='foto')zeichne()}}
  if(opt.paket||offen().filter(m=>m.kind==='foto').length>=PAKET_AB)await pakete(opt.alles)}

async function pakete(alles){
  const l=(alles?[...M]:offen());const gruppen=[[]];let g=0;
  for(const m of l){if(g+m.groesse>PAKET_MAX&&gruppen.at(-1).length){gruppen.push([]);g=0}gruppen.at(-1).push(m);g+=m.groesse}
  for(const gr of gruppen){const teile=[];for(const m of gr){const b=await blobLies(m.id);if(b)teile.push({pfad:`${G.lauf}/${m.eintrag}/${m.datei}`,blob:b,crc:m.crc})}
    const u=uebersicht();for(const[n,t]of[['uebersicht.json',JSON.stringify(u,null,1)],['UEBERSICHT.md',alsText(u)]]){const by=new TextEncoder().encode(t);teile.push({pfad:`${G.lauf}/${n}`,blob:new Blob([by]),crc:crc32(by)})}
    G.paket++;const a=document.createElement('a'),url=URL.createObjectURL(zip(teile));a.href=url;a.download=`${G.lauf}_Paket-${zwei(G.paket)}.zip`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),600000);
    for(const m of gr)if(!m.gesichert){m.gesichert='paket';await setzM(m)}
    if(ordnerStatus!=='bereit')G.geaendert=false;await setzG();melde(`Paket ${G.paket} liegt unter Downloads`);await new Promise(r=>setTimeout(r,800))}}

function zip(teile){ // unkomprimiert, JPEG ist es schon
  const aus=[],zentral=[];let pos=0;const d=new Date(),zeit=d.getHours()<<11|d.getMinutes()<<5|d.getSeconds()>>1,tag=(d.getFullYear()-1980)<<9|(d.getMonth()+1)<<5|d.getDate();
  for(const t of teile){const n=new TextEncoder().encode(t.pfad),g=t.blob.size;
    const h=new DataView(new ArrayBuffer(30));[[0,0x04034b50,4],[4,20,2],[6,0x800,2],[8,0,2],[10,zeit,2],[12,tag,2],[14,t.crc,4],[18,g,4],[22,g,4],[26,n.length,2],[28,0,2]].forEach(([o,v,b])=>b===4?h.setUint32(o,v,true):h.setUint16(o,v,true));
    const c=new DataView(new ArrayBuffer(46));[[0,0x02014b50,4],[4,20,2],[6,20,2],[8,0x800,2],[10,0,2],[12,zeit,2],[14,tag,2],[16,t.crc,4],[20,g,4],[24,g,4],[28,n.length,2],[42,pos,4]].forEach(([o,v,b])=>b===4?c.setUint32(o,v,true):c.setUint16(o,v,true));
    aus.push(h.buffer,n,t.blob);zentral.push(c.buffer,n);pos+=30+n.length+g}
  const zl=zentral.reduce((s,x)=>s+x.byteLength,0),e=new DataView(new ArrayBuffer(22));[[0,0x06054b50,4],[8,teile.length,2],[10,teile.length,2],[12,zl,4],[16,pos,4]].forEach(([o,v,b])=>b===4?e.setUint32(o,v,true):e.setUint16(o,v,true));
  return new Blob([...aus,...zentral,e.buffer],{type:'application/zip'})}

async function ordnerWaehlen(){let schritt='Auswahl';try{const h=await window.showDirectoryPicker({id:'rundgang',mode:'readwrite'});
    // Auf Android kann die Nachfrage scheitern, obwohl Schreiben geht: die Schreibprobe entscheidet
    schritt='Erlaubnis';let e='';try{e=await h.queryPermission({mode:'readwrite'});if(e!=='granted')e=await h.requestPermission({mode:'readwrite'})}catch(f){console.warn(f)}
    if(e==='denied')throw new Error('keine Schreiberlaubnis');schritt='Schreibprobe';
    const p=await h.getDirectoryHandle('Rundgang-Test',{create:true});await schreib(p,'test.txt',new Blob(['ok']));await p.removeEntry('test.txt');await h.removeEntry('Rundgang-Test').catch(()=>{});
    await kvSetz('ordner',h);
    // Neuer Ordner: alles, was noch da ist, auch dorthin schreiben
    for(const m of M)if(m.gesichert){m.gesichert=null;await setzM(m)}
    ordner=h;ordnerStatus='bereit';ordnerFehler='';localStorage.removeItem('ordnerFehler');G.geaendert=!!E.length;melde('Ordner ist bereit. Ab jetzt sichert die App jedes Foto sofort.');if(G.lauf)sichern()}
  catch(f){if(f.name!=='AbortError'){console.error(f);ordnerFehler=`${schritt}: ${f.name}: ${f.message||f}`;localStorage.setItem('ordnerFehler',ordnerFehler);melde('In diesen Ordner kann die App nicht schreiben. Bitte einen anderen wählen oder ohne Ordner starten.',true)}}zeichne()}
async function ordnerWieder(){try{if(await ordner.requestPermission({mode:'readwrite'})==='granted'){ordnerStatus='bereit';G.geaendert=true;melde('Ordner wieder verbunden');sichern()}}catch(f){console.error(f);melde('Bitte den Ordner neu auswählen.',true)}zeichne()}

/* ---------- Einträge ---------- */
async function neu(typ,nach,davor){const ab=G.abschnitte.at(-1).id,abId=nach?nach.abschnitt:davor?davor.abschnitt:ab,l=sortiert(abId);let pos;
  if(davor){const i=l.indexOf(davor);pos=i>0?(l[i-1].pos+davor.pos)/2:davor.pos-1}
  else if(nach){const i=l.indexOf(nach);pos=l[i+1]?(nach.pos+l[i+1].pos)/2:nach.pos+1}
  else pos=(l.at(-1)?.pos||0)+1;
  const n=++G.zaehler[typ];const e={id:(typ==='haus'?'H':'U')+drei(n),typ,abschnitt:abId,pos,nr:'',name:'',notiz:'',laeden:[],zaehler:0,angelegt:new Date().toISOString()};
  await setzG();await setzE(e);E.push(e);return e}
async function loeschMedien(l){for(const m of l){M=M.filter(x=>x!==m);G.geloescht.push(`${m.eintrag}/${m.datei}`);
    await tx(['medien','blobs'],'readwrite',t=>{t.objectStore('medien').delete(m.id);t.objectStore('blobs').delete(m.id)});
    if(m.gesichert==='ordner'&&ordnerStatus==='bereit')try{await(await(await ordner.getDirectoryHandle(G.lauf)).getDirectoryHandle(m.eintrag)).removeEntry(m.datei)}catch(f){console.warn(f)}}
  await geaendert()}
const paketFaellig=()=>{if(ordnerStatus!=='bereit'&&offen().filter(m=>m.kind==='foto').length>=PAKET_AB)sichern()};

/* ---------- Ansichten ---------- */
function geh(a,ersetzen){A=a;history[ersetzen?'replaceState':'pushState'](a,'');kvSetz('ansicht',a);zeichne();scrollTo(0,0)}
addEventListener('popstate',ev=>{if(auf)sprichEnde(false);texteWeg();A=ev.state||{name:'liste'};kvSetz('ansicht',A);zeichne()});
function status(){const n=M.length,o=offen().length;let t,warn=false;
  if(!G.lauf)t='';else if(laeuft)t='Sichert …';else if(ordnerStatus==='fragen'){t='Ordner verbinden';warn=true}
  else if(!n)t='Noch keine Fotos';else if(!o)t=ordnerStatus==='bereit'?`Alle ${n} gesichert`:`Alle ${n} in Paketen`;else{t=ordnerStatus==='bereit'?`${n-o} von ${n} gesichert`:`${o} noch nicht im Paket`}
  const a=G.abschnitte.at(-1);$('#kopf').innerHTML=`<span>${a?esc(a.strasse)+', '+esc(a.seite):'Rundgang'}</span>${t?`<button data-a="sicherung" class="${warn?'warn':''}">${t}</button>`:''}`}
function bilder(l){return l.length?`<div class="streifen">${l.map(m=>`<button class="bild" data-a="foto" data-id="${m.id}"><img src="${m.bild}" alt="">${esc(({...ART.haus,...ART.laden,...ART.umgebung})[m.art]||'')}${m.notiz||M.some(t=>t.foto===m.id)?' <b>+ Notiz</b>':''}</button>`).join('')}</div>`:''}
function toene(l){return l.map(m=>`<div class="ton"><audio controls preload="none" data-ton="${m.id}"></audio><button data-a="tonweg" data-id="${m.id}">Löschen</button></div>`).join('')}
function kacheln(e,arten,laden){return`<div class="kacheln">${Object.entries(arten).map(([k,v])=>{const n=medien(e.id,m=>m.kind==='foto'&&m.art===k&&(m.laden||null)===(laden||null)).length;
  return`<button class="kachel ${n?'da':''}" data-a="knips" data-art="${k}" data-laden="${laden||''}">${v}<small>${n?`${n} Foto${n>1?'s':''}, noch eins`:HILFE[k]||'Foto machen'}</small></button>`}).join('')}</div>`}
const wahl=(feld,w)=>`<div class="wahl" role="group">${w.map(x=>`<button data-a="wahl" data-feld="${feld}" data-wert="${x}" aria-pressed="${formular[feld]===x}">${x}</button>`).join('')}</div>`;

function hinweise(){let h='';
  if(ordnerStatus==='fragen')h+=`<div class="hinweis">Android möchte nach dem Neustart noch einmal wissen, ob die App in deinen Ordner schreiben darf.<button class="knopf voll" data-a="ordnerwieder">Ordner wieder verbinden</button></div>`;
  let k=null;try{k=JSON.parse(localStorage.getItem('kameraOffen'))}catch{}
  if(k&&k.verloren)h+=`<div class="hinweis">Das letzte Foto ist nicht angekommen, weil Android die App während der Aufnahme beendet hat. Bitte mach es noch einmal.<button class="knopf" data-a="verstanden">Verstanden</button></div>`;
  return h}

const ANSICHT={
  start(){const ns=/West|Ost/.test(formular.seite),r=ns?['nach Norden','nach Süden']:['nach Westen','nach Osten'];if(!r.includes(formular.richtung))formular.richtung=r[0];
    return[`<h1>${G.lauf?'Neuer Abschnitt':'Rundgang vorbereiten'}</h1>
    <label for="strasse">Straße</label><input type="text" id="strasse" data-form="strasse" value="${esc(formular.strasse)}"><div class="abstand"></div>
    <label>Welche Straßenseite fotografierst du?</label>${wahl('seite',['Westseite','Ostseite'])}${wahl('seite',['Nordseite','Südseite'])}
    <label>In welche Richtung läufst du?</label>${wahl('richtung',r)}
    <h2>Automatische Sicherung</h2>${ordnerTeil()}
    ${installFrage?'<h2>Startbildschirm</h2><button class="knopf" data-a="install">App auf den Startbildschirm legen</button>':''}`,
    `<button class="knopf voll ganz" data-a="los">Losgehen</button>`]},
  liste(){let h=hinweise()+'<h1>Alle Häuser</h1>';
    for(const a of G.abschnitte){h+=`<h2>${esc(a.strasse)}, ${esc(a.seite)}, ${esc(a.richtung)}</h2>`;const l=sortiert(a.id);
      h+=l.map(e=>{const f=medien(e.id,m=>m.kind==='foto'),t=medien(e.id,m=>m.kind==='ton').length;const fehlt=e.typ==='haus'?PFLICHT.filter(p=>!f.some(m=>m.art===p)).map(p=>ART.haus[p]):[];const b=(f.find(m=>m.art==='front')||f[0])?.bild;
        return`<button class="zeile" data-a="oeffne" data-id="${e.id}"><span class="schild ${e.typ==='haus'?'':'u'}">${e.typ==='haus'?esc(e.nr||'?'):'Umg.'}</span><span>${esc(titel(e))}<span>${f.length} Foto${f.length===1?'':'s'}${t?`, ${t} Aufnahme${t>1?'n':''}`:''}${e.laeden.length?`, ${e.laeden.length} ${e.laeden.length>1?'Läden':'Laden'}`:''}</span>${fehlt.length?`<span class="fehlt">Fehlt: ${fehlt.join(', ')}</span>`:''}</span>${b?`<img src="${b}" alt="">`:'<span></span>'}</button>`}).join('')||'<p class="klein">Noch nichts erfasst.</p>'}
    h+=`<div class="abstand"></div><button class="knopf" data-a="abschnitt">Andere Straßenseite oder Straße beginnen</button><div class="reihe"><button class="knopf" data-a="sicherung">Sicherung</button><button class="knopf" data-a="ende">Rundgang beenden</button></div>`;
    return[h,`<button class="knopf" data-a="umgebung">Umgebung</button><button class="knopf voll" style="grid-column:2/-1" data-a="neueshaus">Neues Haus</button>`]},
  eintrag(){const e=eintrag(A.id);if(!e){A={name:'liste'};return ANSICHT.liste()}
    const haus=e.typ==='haus',l=sortiert(e.abschnitt),hatNaechstes=l.slice(l.indexOf(e)+1).some(x=>x.typ==='haus');let h=hinweise();
    if(haus)h+=`<div class="hauskopf"><div><label for="nr">Hausnummer</label><input id="nr" class="schild" type="text" inputmode="numeric" data-f="nr" value="${esc(e.nr)}" placeholder="Nr. ?" autocomplete="off"></div><div><label for="name">Name (freiwillig)</label><input id="name" type="text" data-f="name" value="${esc(e.name)}" autocomplete="off"></div></div>`;
    else{const i=l.indexOf(e),v=l.slice(0,i).reverse().find(x=>x.typ==='haus'),n=l.slice(i+1).find(x=>x.typ==='haus');h+=`<h1>Umgebung</h1><p class="klein">${v?'Nach '+esc(titel(v)):'Vor dem ersten Haus'}${n?', vor '+esc(titel(n)):''}</p><label for="name">Was ist zu sehen?</label><input id="name" type="text" data-f="name" value="${esc(e.name)}" autocomplete="off"><div class="abstand"></div>`}
    h+=kacheln(e,tauschFuer(e))+bilder(medien(e.id,m=>m.kind==='foto'&&!m.laden));
    h+=`<button class="knopf sprich abstand" data-a="sprich">${haus?'Zum Haus sprechen':'Dazu sprechen'}</button>${toene(medien(e.id,m=>m.kind==='ton'&&!m.laden&&!m.foto))}
      <div class="abstand"></div><label for="notiz">Oder tippen</label><textarea id="notiz" data-f="notiz">${esc(e.notiz)}</textarea>`;
    if(haus){h+=`<h2>Läden in diesem Haus</h2>${e.laeden.map((x,i)=>`<section class="laden"><label for="l${x.id}">Laden ${i+1}</label><input id="l${x.id}" type="text" data-lf="name" data-laden="${x.id}" value="${esc(x.name)}" placeholder="Name auf dem Schild" autocomplete="off"><div class="abstand"></div>${kacheln(e,ART.laden,x.id)}${bilder(medien(e.id,m=>m.kind==='foto'&&m.laden===x.id))}<div class="reihe"><button class="knopf sprich" data-a="sprich" data-laden="${x.id}">Dazu sprechen</button><button class="knopf weg" data-a="ladenweg" data-laden="${x.id}">Entfernen</button></div>${toene(medien(e.id,m=>m.kind==='ton'&&m.laden===x.id&&!m.foto))}</section>`).join('')}<button class="knopf" data-a="laden">Laden hinzufügen</button>`}
    h+=`<h2>Mehr</h2><button class="knopf" data-a="galerie">Fotos aus der Galerie übernehmen</button><div class="reihe"><button class="knopf" data-a="davor">Haus davor einfügen</button><button class="knopf weg" data-a="eintragweg">${haus?'Haus löschen':'Löschen'}</button></div>`;
    return[h,`<button class="knopf" data-a="liste">Liste</button><button class="knopf" data-a="umgebung">Umgebung</button><button class="knopf voll" data-a="naechstes">${hatNaechstes?'Zum nächsten Haus':'Nächstes Haus'}</button>`]},
  foto(){const m=M.find(x=>x.id===A.id);if(!m){A={name:'liste'};return ANSICHT.liste()}const e=eintrag(m.eintrag),arten=m.laden?ART.laden:tauschFuer(e);
    return[`<h1>${esc(titel(e))}</h1><img class="gross" data-gross="${m.id}" src="${m.bild}" alt="Aufgenommenes Foto"><label>Was zeigt das Foto?</label><div class="arten">${Object.entries(arten).map(([k,v])=>`<button data-a="art" data-art="${k}" aria-pressed="${m.art===k}">${v}</button>`).join('')}</div>
    <button class="knopf sprich" data-a="sprich" data-foto="${m.id}">Zu diesem Foto sprechen</button>${toene(M.filter(t=>t.foto===m.id))}<div class="abstand"></div><label for="fn">Oder tippen</label><textarea id="fn" data-mf="${m.id}">${esc(m.notiz)}</textarea><button class="knopf weg abstand" data-a="fotoweg" data-id="${m.id}">Foto löschen</button>`,
    `<button class="knopf voll ganz" data-a="zurueck">Fertig</button>`]},
  sicherung(){const o=offen().length,g=M.reduce((s,m)=>s+m.groesse,0)/1048576;return[`${hinweise()}<h1>Sicherung</h1><p>${M.length-o} von ${M.length} Fotos und Aufnahmen sind gesichert (${g.toFixed(0)} MB).</p>${ordnerTeil()}
    <h2>Pakete von Hand</h2><p class="klein">Schreibt alles als ZIP in deine Downloads, zum Beispiel als zusätzliche Kopie.</p><button class="knopf" data-a="alles">Alles als ZIP ablegen</button>
    <h2>Neu anfangen</h2><p class="klein">Löscht alles aus der App. Dateien im Ordner und in den Downloads bleiben.</p><button class="knopf weg" data-a="leeren">App leeren</button>`,`<button class="knopf voll ganz" data-a="zurueck">Zurück</button>`]},
  ende(){const o=offen().length,ok=ordnerStatus==='bereit'&&!o&&!G.geaendert;return[`${hinweise()}<h1>${laeuft?'Wird gesichert …':ok?'Alles ist gesichert':o?'Noch nicht alles gesichert':'Pakete liegen bereit'}</h1>
    <p>Häuser: ${E.filter(e=>e.typ==='haus'&&!leer(e)).length}, Fotos: ${M.filter(m=>m.kind==='foto').length}, Aufnahmen: ${M.filter(m=>m.kind==='ton').length}</p>
    ${ordnerStatus==='bereit'?`<p>Kopiere auf den PC den Ordner <b>${esc(G.lauf)}</b> aus <b>${esc(ordner.name)}</b> auf deinem Handy.</p>`:`<p>Kopiere auf den PC alle Dateien aus <b>Downloads</b>, die mit <b>${esc(G.lauf)}</b> beginnen (${G.paket} Paket${G.paket===1?'':'e'}). Prüfe dort kurz, ob alle da sind.</p>`}
    <p class="klein">Leere die App erst, wenn alles am PC angekommen ist.</p>${o?'<button class="knopf" data-a="ende">Noch einmal sichern</button>':''}`,`<button class="knopf voll ganz" data-a="liste">Weiter fotografieren</button>`]}
};
function ordnerTeil(){if(ordnerStatus==='bereit')return`<p>Jedes Foto wird sofort in den Ordner <b>${esc(ordner.name)}</b> geschrieben und geprüft.</p><button class="knopf" data-a="ordner">Anderen Ordner wählen</button>`;
  if(kannOrdner())return`<p>Wähle einmal einen Ordner auf dem Handy. Lege am besten unter Dokumente einen neuen, leeren an. Danach sichert die App jedes Foto von selbst.</p>${ordnerFehler?`<p class="klein">Letzter Fehler: ${esc(ordnerFehler)}</p>`:''}<button class="knopf" data-a="ordner">Ordner auswählen</button><p class="klein abstand">Ohne Ordner legt die App etwa alle ${PAKET_AB} Fotos ein ZIP-Paket in die Downloads.</p>`;
  return`<p>Die App legt etwa alle ${PAKET_AB} Fotos von selbst ein ZIP-Paket in deine Downloads. Fragt Chrome nach mehreren Downloads, tippe auf Zulassen.</p>`}

function zeichne(){urls.forEach(u=>URL.revokeObjectURL(u));urls=[];const[h,f]=(ANSICHT[A.name]||ANSICHT.start)();$('#inhalt').innerHTML=h;$('#fuss').innerHTML=f;status();
  const g=$('[data-gross]');if(g)blobLies(g.dataset.gross).then(b=>{if(b&&g.isConnected){const u=URL.createObjectURL(b);urls.push(u);g.src=u}});
  document.querySelectorAll('[data-ton]').forEach(a=>blobLies(a.dataset.ton).then(b=>{if(b&&a.isConnected){const u=URL.createObjectURL(b);urls.push(u);a.src=u}}))}

/* ---------- Bedienung ---------- */
document.addEventListener('input',ev=>{const t=ev.target,d=t.dataset;
  if(d.form)formular[d.form]=t.value;
  else if(d.f){const e=eintrag(A.id);e[d.f]=t.value.trim();merkeText('e',e)}
  else if(d.lf){const e=eintrag(A.id);e.laeden.find(l=>l.id===d.laden)[d.lf]=t.value.trim();merkeText('e',e)}
  else if(d.mf){const m=M.find(x=>x.id===d.mf);m.notiz=t.value.trim();merkeText('m',m)}});
let beschaeftigt=false;
document.addEventListener('click',async ev=>{const b=ev.target.closest('[data-a]');if(!b)return;const d=b.dataset,a=d.a,e=A.name==='eintrag'?eintrag(A.id):null;
  // Kamera, Mikrofon und Ordnerwahl müssen direkt im Tippen starten
  if(a==='knips')return kameraAuf({eintrag:e.id,art:d.art,laden:d.laden||null});
  if(a==='galerie')return galerieAuf({eintrag:e.id,art:e.typ==='haus'?'detail':'sonstiges',laden:null});
  if(a==='sprich'){const f=d.foto&&M.find(m=>m.id===d.foto),x=f?eintrag(f.eintrag):e;const lad=f?f.laden:d.laden||null;
    return sprich({eintrag:x.id,laden:lad,foto:d.foto||null,text:'Aufnahme zu '+titel(x)+(f?', Foto':lad?', '+(x.laeden.find(l=>l.id===lad)?.name||'Laden'):'')})}
  if(a==='fertig')return sprichEnde(false);if(a==='verwerfen')return sprichEnde(true);
  if(a==='ordner')return ordnerWaehlen();if(a==='ordnerwieder')return ordnerWieder();
  if(beschaeftigt)return;beschaeftigt=true;
  try{await texteWeg();await AKTION[a]?.(d,e)}catch(f){speicherFehler(f)}finally{beschaeftigt=false}});
const AKTION={
  wahl(d){formular[d.feld]=d.wert;zeichne()},
  async install(){installFrage.prompt();await installFrage.userChoice;installFrage=null;zeichne()},
  verstanden(){localStorage.removeItem('kameraOffen');zeichne()},
  async los(){if(!formular.strasse.trim())return melde('Bitte die Straße eintragen.',true);
    navigator.storage?.persist?.();gpsAn();if(!G.lauf)G.lauf='Rundgang_'+stempel();
    G.abschnitte.push({id:'A'+(G.abschnitte.length+1),strasse:formular.strasse.trim(),seite:formular.seite,richtung:formular.richtung,begonnen:new Date().toISOString()});await geaendert();
    const e=await neu('haus');geh({name:'liste'},true);geh({name:'eintrag',id:e.id})},
  liste(){geh({name:'liste'});paketFaellig()},
  oeffne(d){geh({name:'eintrag',id:d.id})},
  abschnitt(){geh({name:'start'})},
  sicherung(){if(A.name!=='sicherung')geh({name:'sicherung'})},
  zurueck(){history.back()},
  async neueshaus(){const l=sortiert(G.abschnitte.at(-1).id).at(-1);const e=l&&l.typ==='haus'&&leer(l)?l:await neu('haus');geh({name:'eintrag',id:e.id});paketFaellig()},
  async umgebung(d,e){const n=await neu('umgebung',e);geh({name:'eintrag',id:n.id});paketFaellig()},
  async naechstes(d,e){const l=sortiert(e.abschnitt),n=l.slice(l.indexOf(e)+1).find(x=>x.typ==='haus');
    if(!n&&e.typ==='haus'&&leer(e))return melde('Bei diesem Haus ist noch nichts erfasst.');
    geh({name:'eintrag',id:(n||await neu('haus',e)).id});paketFaellig()},
  async davor(d,e){const n=await neu('haus',null,e);geh({name:'eintrag',id:n.id});melde('Neues Haus davor eingefügt')},
  async laden(d,e){e.laeden.push({id:'L'+Date.now().toString(36),name:'',notiz:''});await setzE(e);await geaendert();zeichne();const s=document.querySelectorAll('.laden');s[s.length-1].scrollIntoView({block:'center'})},
  async ladenweg(d,e){const l=medien(e.id,m=>m.laden===d.laden);if(!confirm(l.length?`Laden mit ${l.length} Fotos und Aufnahmen löschen?`:'Laden entfernen?'))return;await loeschMedien(l);e.laeden=e.laeden.filter(x=>x.id!==d.laden);await setzE(e);zeichne()},
  async eintragweg(d,e){const l=medien(e.id);if(!leer(e)&&!confirm(`${titel(e)} mit ${l.length} Fotos und Aufnahmen löschen?`))return;await loeschMedien(l);E=E.filter(x=>x!==e);await tx('eintraege','readwrite',t=>t.objectStore('eintraege').delete(e.id));geh({name:'liste'},true)},
  foto(d){geh({name:'foto',id:d.id})},
  async art(d){const m=M.find(x=>x.id===A.id);m.art=d.art;await setzM(m);await geaendert();zeichne()},
  async fotoweg(d){const m=M.find(x=>x.id===d.id),t=M.filter(x=>x.foto===d.id);if(!confirm(t.length?'Foto und die Aufnahme dazu löschen?':'Foto löschen?'))return;await loeschMedien([m,...t]);history.back()},
  async tonweg(d){if(!confirm('Aufnahme löschen?'))return;await loeschMedien([M.find(x=>x.id===d.id)]);zeichne()},
  async alles(){if(!M.length)return melde('Es gibt noch keine Fotos.');await sichern({paket:true,alles:true});zeichne()},
  async ende(){if(A.name!=='ende')geh({name:'ende'});await sichern(ordnerStatus==='bereit'?{}:{paket:offen().length>0||G.geaendert});
    if(ordnerStatus!=='bereit'&&(offen().length||G.geaendert))await sichern({paket:true});if(A.name==='ende')zeichne()},
  async leeren(){const o=offen().length;if(!confirm(o?`Achtung: ${o} Fotos oder Aufnahmen sind noch nicht gesichert. Trotzdem alles löschen?`:'Sind alle Dateien am PC angekommen? Dann wird die App jetzt geleert.'))return;if(!confirm('Wirklich alles aus der App löschen?'))return;
    await tx(['kv','eintraege','medien','blobs'],'readwrite',t=>{for(const s of['kv','eintraege','medien','blobs'])t.objectStore(s).clear()});localStorage.removeItem('kameraOffen');if(ordner)await kvSetz('ordner',ordner);location.reload()}
};
addEventListener('beforeinstallprompt',ev=>{ev.preventDefault();installFrage=ev;if(A.name==='start')zeichne()});
document.addEventListener('visibilitychange',()=>{if(document.hidden){if(auf)sprichEnde(false);texteWeg();gpsAus()}else if(G.lauf)gpsAn()});

(async()=>{try{db=await dbAuf();G=await kvLies('grund')||G;E=await alle('eintraege');M=await alle('medien');ordner=await kvLies('ordner')||null}
  catch(f){console.error(f);$('#inhalt').innerHTML='<h1>Die App kann hier nicht speichern</h1><p>Bitte in Chrome öffnen, nicht im Inkognito-Modus.</p>';return}
  if(ordner){try{ordnerStatus=!ordner.queryPermission||await ordner.queryPermission({mode:'readwrite'})==='granted'?'bereit':'fragen'}catch{ordnerStatus='fragen'}}
  let k=null;try{k=JSON.parse(localStorage.getItem('kameraOffen'))}catch{}if(k)localStorage.setItem('kameraOffen',JSON.stringify({...k,verloren:true}));
  const letzte=await kvLies('ansicht');A=G.lauf?(letzte||{name:'liste'}):{name:'start'};
  if(G.lauf){gpsAn();history.replaceState({name:'liste'},'');if(A.name!=='liste')history.pushState(A,'')}else history.replaceState(A,'');
  zeichne();if(G.lauf&&ordnerStatus==='bereit'&&(offen().length||G.geaendert))sichern();
  if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js').catch(f=>console.warn(f))})();
