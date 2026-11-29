import {readOne,STORE} from './db.js';
import {safeSegment,type Revision,type Snapshot} from './model.js';
import {textBytes,type ZipEntry} from './zip.js';

// JSON from stored API responses. Streaming encoding avoids a second full JSON string.
export async function* jsonBytes(value: any): AsyncGenerator<Uint8Array> {
  if(typeof value==='string') {
    yield* textBytes('"');
    for(let at=0;at<value.length;) {
      let end=Math.min(value.length,at+8192);
      if(end<value.length && /[\uD800-\uDBFF]/.test(value[end-1]))end--;
      yield* textBytes(JSON.stringify(value.slice(at,end)).slice(1,-1)); at=end;
    }
    yield* textBytes('"');
  } else if(Array.isArray(value)) {
    yield* textBytes('[');
    for(let i=0;i<value.length;i++){if(i)yield* textBytes(',');yield* jsonBytes(value[i]??null);}
    yield* textBytes(']');
  } else if(value!==null && typeof value==='object') {
    yield* textBytes('{'); let first=true;
    for(const key in value) {
      if(!Object.hasOwn(value,key) || value[key]===undefined)continue;
      if(!first)yield* textBytes(',');first=false;
      yield* jsonBytes(key);yield* textBytes(':');yield* jsonBytes(value[key]);
    }
    yield* textBytes('}');
  } else yield* textBytes(JSON.stringify(value)??'null');
}
async function* markdown(raw: any): AsyncGenerator<Uint8Array> {
  const mapping=raw?.mapping||{}, sequence:any[]=[], visited=new Set<string>();let id=raw?.current_node;
  while(id && !visited.has(id)) {
    visited.add(id);const node=mapping[id];if(!node)break;
    if(node.message && ['user','assistant'].includes(node.message.author?.role))sequence.push(node.message);
    id=node.parent;
  }
  yield* textBytes('# '+(raw?.title||'ChatGPT conversation')+'\n\n');
  for(let i=sequence.length-1;i>=0;i--) {
    const m=sequence[i];
    yield* textBytes('## '+(m.author.role==='user'?'Пользователь':'Ассистент')+'\n\n');
    let first=true;
    for(const part of m.content?.parts||[])if(typeof part==='string') {
      if(!first)yield* textBytes('\n');first=false;yield* textBytes(part);
    }
    if(i)yield* textBytes('\n\n---\n\n');
  }
}
export async function* snapshotFiles(snapshot: Snapshot,
  load: (key: string)=>Promise<Revision|undefined> = key=>readOne<Revision>(STORE.revisions,key),
  signal?: AbortSignal): AsyncGenerator<ZipEntry> {
  if(snapshot.status==='running' || !snapshot.entries.length)throw Error('Снимок ещё не готов или пуст');
  const manifest={format:'chatvault-0.1',archive:'ZIP64 STORE UTF-8',snapshotId:snapshot.id,
    createdAt:snapshot.createdAt,status:snapshot.status,discovered:snapshot.discovered,
    exported:snapshot.entries.length,added:snapshot.added,changed:snapshot.changed,unchanged:snapshot.unchanged,
    missingAttachments:snapshot.missingAttachments,errors:snapshot.errors,
    limitations:['Вложения: только ссылки в исходном JSON, без файлов','Инструкции проектов и память аккаунта не выгружаются','Только локально сохранённые беседы; полнота аккаунта не гарантируется']};
  yield {name:'manifest.json',data:jsonBytes(manifest)};
  yield {name:'README.txt',data:textBytes('ChatVault — локальный ZIP64 без сжатия. conversation.raw.json: полный сохранённый граф сообщений. conversation.md: основная ветка. Вложения НЕ скачиваются. Порядковый номер папки соответствует записи в снимке.\n')};
  for(let i=0;i<snapshot.entries.length;i++) {
    signal?.throwIfAborted();const entry=snapshot.entries[i];
    const revision=await load(`${entry.chatId}:${entry.hash}`);
    signal?.throwIfAborted();
    if(!revision || revision.chatId!==entry.chatId || revision.hash!==entry.hash)throw Error(`Не найдена корректная ревизия ${entry.chatId}`);
    const raw:any=revision.raw;
    // Ordinal guarantees unique paths even for repeated IDs/titles in old snapshots.
    const folder=`chats/${String(i+1).padStart(8,'0')}_${safeSegment(raw?.title||entry.chatId)}`;
    yield {name:`${folder}/conversation.raw.json`,data:jsonBytes(raw)};
    yield {name:`${folder}/conversation.md`,data:markdown(raw)};
    // Only this revision is retained until both of its files have drained to disk.
  }
}
