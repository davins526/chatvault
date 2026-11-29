import {readOne,scanStore,STORE} from './db.js';
import type {Snapshot} from './model.js';
import {createZipDirectory} from './zip-directory.js';
import {snapshotFiles} from './export-data.js';
import {writeZip64,type ZipProgress,type ZipSink} from './zip.js';

type SavePicker = (options: {suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<FileSystemFileHandle>;
const save=document.getElementById('save') as HTMLButtonElement;
const cancel=document.getElementById('cancel') as HTMLButtonElement;
const status=document.getElementById('status')!;
const details=document.getElementById('details')!;
const bar=document.getElementById('progress') as HTMLProgressElement;
let snapshot: Snapshot|undefined, controller: AbortController|undefined, active=false;
function beforeUnload(e: BeforeUnloadEvent){if(active){e.preventDefault();e.returnValue='';}}
window.addEventListener('beforeunload',beforeUnload);
window.addEventListener('pagehide',()=>controller?.abort());
cancel.addEventListener('click',()=>{controller?.abort();cancel.disabled=true;status.textContent='Отмена и очистка временного файла…';});

async function initialize() {
  const id=new URLSearchParams(location.search).get('snapshot');
  if(id)snapshot=await readOne<Snapshot>(STORE.snapshots,id);
  else for await(const candidate of scanStore<Snapshot>(STORE.snapshots)) {
    if(candidate.status!=='running' && candidate.entries.length && (!snapshot || candidate.createdAt>snapshot.createdAt))snapshot=candidate;
  }
  if(!snapshot || snapshot.status==='running' || !snapshot.entries.length)throw Error('Нет готового непустого снимка');
  details.textContent=`${new Date(snapshot.createdAt).toLocaleString('ru-RU')} · ${snapshot.entries.length} чатов · ${snapshot.status==='complete'?'полный снимок':'неполный снимок'}`;
  if(typeof (window as any).showSaveFilePicker!=='function')throw Error('Браузер не предоставляет выбор файла для потоковой записи. Данные сохранены в этом профиле. В Brave проверьте поддержку File System Access API; не удаляйте расширение.');
  if(!navigator.locks)throw Error('Браузер не поддерживает блокировку параллельных экспортов');
  save.disabled=false;status.textContent='Выберите файл. Экспорт читает только локальную базу, без запросов к ChatGPT.';
}
save.addEventListener('click',async()=>{
  if(active || !snapshot)return;
  active=true;save.disabled=true;cancel.disabled=false;controller=new AbortController();
  const chosen=snapshot, signal=controller.signal;
  let sink: ZipSink|undefined, ownsSink=false, committed=false;
  try {
    // Must be the FIRST asynchronous operation, directly in this tab's click handler.
    const handle=await ((window as any).showSaveFilePicker as SavePicker)({
      suggestedName:`ChatVault-${chosen.createdAt.slice(0,10)}-${chosen.entries.length}-chats.zip`,
      types:[{description:'ZIP64 archive',accept:{'application/zip':['.zip']}}]
    });
    signal.throwIfAborted();
    await navigator.locks.request('chatvault-export',{ifAvailable:true},async lock=>{
      if(!lock)throw Error('Экспорт уже идёт в другой вкладке ChatVault');
      signal.throwIfAborted();
      // No keepExistingData: the browser stages a replacement until close succeeds.
      const writable=await handle.createWritable();
      sink={write:bytes=>writable.write(bytes as Uint8Array<ArrayBuffer>),close:()=>writable.close(),abort:reason=>writable.abort(reason)};
      signal.throwIfAborted();
      const directory=await createZipDirectory();
      let lastUpdate=0;
      const progress=(p: ZipProgress)=>{
        if(p.phase==='commit'){cancel.disabled=true;status.textContent='Завершение записи файла…';return;}
        if(performance.now()-lastUpdate<100 && p.phase==='files')return;lastUpdate=performance.now();
        bar.max=chosen.entries.length*2+2;bar.value=Number(p.files);
        const gib=(Number(p.bytes)/1073741824).toFixed(2);
        status.textContent=`Записано ${gib} GiB · файлов ${p.files}/${bar.max} · ${p.phase==='directory'?'Каталог ZIP…':p.name}`;
      };
      ownsSink=true;
      const bytes=await writeZip64(snapshotFiles(chosen,undefined,signal),sink,directory,{signal,onProgress:progress});
      committed=true;bar.value=bar.max;
      status.textContent=`ZIP сохранён: ${bytes.toLocaleString('ru-RU')} байт. Проверьте архив в 7-Zip. ${chosen.status!=='complete'?'Внимание: снимок неполный.':''}`;
    });
  } catch(error) {
    if(sink && !ownsSink && !committed)await sink.abort(error).catch(()=>{});
    const aborted=signal.aborted || (error instanceof DOMException && error.name==='AbortError');
    status.textContent=aborted?'Экспорт отменён. Локальный снимок сохранён.':`Ошибка экспорта: ${String(error)}. Локальный снимок сохранён.`;
  } finally {
    active=false;controller=undefined;save.disabled=false;cancel.disabled=true;
  }
});
void initialize().catch(error=>{status.textContent=String(error);});
