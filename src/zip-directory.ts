import type {ZipDirectory} from './zip.js';
// Separate disposable database: never changes the vault schema or its snapshots.
// Caller holds the origin-wide chatvault-export Web Lock while this exists.
const TEMP_DB='chatvault-zip64-temporary';
function deleted(): Promise<void> {
  return new Promise((resolve,reject)=>{
    const r=indexedDB.deleteDatabase(TEMP_DB);
    r.onsuccess=()=>resolve(); r.onerror=()=>reject(r.error);
    r.onblocked=()=>reject(Error('Temporary ZIP directory is busy'));
  });
}
export async function createZipDirectory(): Promise<ZipDirectory> {
  await deleted(); // Also removes metadata left by a terminated export tab.
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const r=indexedDB.open(TEMP_DB,1);
    r.onupgradeneeded=()=>r.result.createObjectStore('records',{autoIncrement:true}).createIndex('name','name',{unique:true});
    r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);
  });
  let disposed=false;
  return {
    async add(name,record) {
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('records','readwrite');
        tx.objectStore('records').add({name,record});
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error?.name==='ConstraintError'?Error('Duplicate ZIP name: '+name):tx.error);
      });
    },
    async *records() {
      let last: IDBValidKey|undefined;
      while(true) {
        const item=await new Promise<{key:IDBValidKey;record:Uint8Array}|undefined>((resolve,reject)=>{
          const tx=db.transaction('records','readonly');
          const r=tx.objectStore('records').openCursor(last===undefined?undefined:IDBKeyRange.lowerBound(last,true));
          let row: {key:IDBValidKey;record:Uint8Array}|undefined;
          r.onsuccess=()=>{const c=r.result; if(c)row={key:c.key,record:c.value.record};};
          tx.oncomplete=()=>resolve(row); tx.onabort=()=>reject(tx.error);
        });
        if(!item)return; last=item.key; yield item.record;
      }
    },
    async dispose() { if(!disposed){db.close(); await deleted(); disposed=true;} }
  };
}
