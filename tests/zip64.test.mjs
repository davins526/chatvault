import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {writeZip64,textBytes,updateCrc32,centralHeader,dataDescriptor,endRecords,CHUNK_SIZE} from '../dist/zip.js';
import {createZipDirectory} from '../dist/zip-directory.js';
import {snapshotFiles,jsonBytes} from '../dist/export-data.js';
import {openVault,putOne,readOne,scanStore,snapshotSummary,STORE} from '../dist/db.js';

const bytes=async source=>{const a=[];for await(const b of source)a.push(b);return Buffer.concat(a);};
const entry=(name,text='hello')=>({name,data:textBytes(text)});
async function* entries(...items){yield* items;}
function output(overrides={}) {
  const chunks=[];const state={closed:false,aborted:0};
  return {chunks,state,sink:{async write(b){chunks.push(Buffer.from(b));},async close(){state.closed=true;},async abort(){state.aborted++;},...overrides}};
}
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);

test('CRC32 standard vector, incremental chunks and empty file',()=>{
  let crc=0xffffffff;
  for(const b of ['123','456','789'])crc=updateCrc32(crc,new TextEncoder().encode(b));
  assert.equal((crc^0xffffffff)>>>0,0xcbf43926);
  assert.equal((updateCrc32(0xffffffff,new Uint8Array())^0xffffffff)>>>0,0);
});
test('ZIP64 sizes, offsets and counts preserve values across 4 GiB and 2^53',()=>{
  const small=view(endRecords(3n,300n,1000n));
  assert.equal(small.getUint16(84,true),3);assert.equal(small.getUint16(86,true),3);
  assert.equal(small.getUint32(88,true),300);assert.equal(small.getUint32(92,true),1000);
  for(const n of [0xfffffffen,0xffffffffn,0x100000000n,0x100000001n,2n**53n+123n]) {
    const c=centralHeader('x',123,n,n+1n),v=view(c);
    assert.equal(v.getUint32(20,true),0xffffffff);
    assert.equal(v.getBigUint64(51,true),n);
    assert.equal(v.getBigUint64(59,true),n);
    assert.equal(v.getBigUint64(67,true),n+1n);
    assert.equal(view(dataDescriptor(123,n)).getBigUint64(8,true),n);
    const e=view(endRecords(70000n,n,n+1n));
    assert.equal(e.getBigUint64(24,true),70000n);assert.equal(e.getBigUint64(40,true),n);
    assert.equal(e.getBigUint64(64,true),n*2n+1n);
    assert.equal(e.getUint16(84,true),0xffff);
  }
  assert.throws(()=>dataDescriptor(0,2n**64n),/overflow/);
  assert.throws(()=>endRecords(-1n,0n,0n),/overflow/);
});
test('writer crosses 4 GiB using synthetic offsets with tiny buffers',async()=>{
  const out=output(),directory=await createZipDirectory(),start=0xffffffffn-50n;
  const end=await writeZip64(entries(entry('first'),entry('second')),out.sink,directory,{startOffset:start});
  const central=out.chunks.filter(b=>b.readUInt32LE(0)===0x02014b50);
  const at=b=>b.readBigUInt64LE(46+b.readUInt16LE(28)+20);
  assert.equal(at(central[0]),start);assert.ok(at(central[1])>0xffffffffn);
  const tail=out.chunks.at(-1);
  assert.ok(tail.readBigUInt64LE(48)>0xffffffffn);assert.equal(end,start+BigInt(Buffer.concat(out.chunks).length));
  assert.equal(out.state.closed,true);assert.equal(out.state.aborted,0);
});
test('UTF-8, empty archive, CRC descriptor and valid ZIP64 end records',async()=>{
  for(const files of [[],[entry('кириллица/😀.txt','Привет 😀'),entry('empty','')]]) {
    const out=output();await writeZip64(entries(...files),out.sink,await createZipDirectory());
    const b=Buffer.concat(out.chunks);assert.equal(b.readUInt32LE(b.length-22),0x06054b50);
    assert.equal(b.readBigUInt64LE(b.length-98+24),BigInt(files.length));
    if(files.length){assert.equal(b.readUInt16LE(6),0x808);assert.equal(b.readUInt16LE(4),45);}
  }
});
test('backpressure blocks producer and bounds writes to 64 KiB',async()=>{
  let release;const gate=new Promise(r=>release=r);let pulled=0,inflight=0,max=0;
  const out=output({async write(b){max=Math.max(max,++inflight);assert.ok(b.length<=CHUNK_SIZE);await gate;inflight--;}});
  const source=async function*(){pulled++;yield entry('one','x'.repeat(CHUNK_SIZE*3));pulled++;yield entry('two');};
  const job=writeZip64(source(),out.sink,await createZipDirectory());
  await new Promise(r=>setTimeout(r,20));assert.equal(pulled,1);release();await job;assert.equal(max,1);
});
test('streams 96 MiB beyond the former 80 MiB limit without retaining payloads',async()=>{
  const chunk=new Uint8Array(CHUNK_SIZE).fill(42);let written=0n;
  const directory=await createZipDirectory();
  async function* data(){for(let i=0;i<1536;i++)yield chunk;}
  const sink={async write(b){written+=BigInt(b.length);},async close(){},async abort(){assert.fail('unexpected abort');}};
  await writeZip64(entries({name:'96MiB.bin',data:data()}),sink,directory);
  assert.ok(written>96n*1024n*1024n);
});
test('duplicate and unsafe paths abort the transaction instead of overwriting files',async()=>{
  for(const files of [[entry('same'),entry('same')],[entry('../escape')],[entry('/absolute')],[entry('x\\y')],[entry('a'.repeat(65536))]]) {
    const out=output();await assert.rejects(writeZip64(entries(...files),out.sink,await createZipDirectory()));
    assert.equal(out.state.aborted,1);assert.equal(out.state.closed,false);
  }
});
test('read, disk, directory and close errors abort and delete temporary metadata',async()=>{
  for(const stage of ['read','write','directory','close']) {
    const out=output(stage==='write'?{async write(){throw Error('write failure');}}:stage==='close'?{async close(){throw Error('close failure');}}:{});
    const directory=await createZipDirectory();
    if(stage==='directory')directory.add=async()=>{throw Error('directory failure');};
    async function* source(){if(stage==='read')throw Error('read failure');yield entry('test');}
    await assert.rejects(writeZip64(source(),out.sink,directory),/failure/);
    assert.equal(out.state.aborted,1);assert.equal(out.state.closed,false);
    assert.equal((await indexedDB.databases()).some(x=>x.name==='chatvault-zip64-temporary'),false);
  }
});
test('cancel before start and during write never commits and closes iterators',async()=>{
  for(const early of [true,false]) {
    const controller=new AbortController();let returned=false;
    const out=output({async write(){controller.abort();}});
    async function* source(){try{yield entry('test');}finally{returned=true;}}
    if(early)controller.abort();
    await assert.rejects(writeZip64(source(),out.sink,await createZipDirectory(),{signal:controller.signal}),{name:'AbortError'});
    assert.equal(out.state.closed,false);assert.equal(out.state.aborted,1);if(!early)assert.equal(returned,true);
  }
});
test('cancel while replaying directory aborts instead of committing',async()=>{
  const controller=new AbortController(),out=output();
  await assert.rejects(writeZip64(entries(entry('test')),out.sink,await createZipDirectory(),{
    signal:controller.signal,onProgress:p=>{if(p.phase==='directory')controller.abort();}
  }),{name:'AbortError'});
  assert.equal(out.state.aborted,1);assert.equal(out.state.closed,false);
});
test('streaming JSON and text preserve escapes, Unicode and surrogate boundaries',async()=>{
  const value={title:'😀'.repeat(9000),text:'a'.repeat(16383)+'😀\n\u0000"\\',arr:[1,null,false,{},[]],skip:undefined};
  assert.deepEqual(JSON.parse((await bytes(jsonBytes(value))).toString()),JSON.parse(JSON.stringify(value)));
  assert.equal((await bytes(textBytes(value.text))).toString(),value.text);
});
test('snapshot iterator reads revisions sequentially and names duplicates uniquely',async()=>{
  const snapshot={id:'legacy',createdAt:'2026-01-01',status:'partial',entries:[{chatId:'abcdefghA',hash:'h'},{chatId:'abcdefghB',hash:'h'},{chatId:'abcdefghA',hash:'h'}],errors:[]};
  let reads=0;const files=[];
  const gen=snapshotFiles(snapshot,async key=>{reads++;return {chatId:key.split(':')[0],hash:'h',raw:{title:'same',mapping:{}}};});
  for await(const file of gen){files.push(file.name);await bytes(file.data);assert.ok(reads<=Math.ceil((files.length-2)/2));}
  assert.equal(new Set(files).size,8);assert.equal(reads,3);
  const out=output();await assert.rejects(writeZip64(snapshotFiles(snapshot,async()=>undefined),out.sink,await createZipDirectory()),/ревизия/);
  assert.equal(out.state.aborted,1);
});
test('legacy IndexedDB version 1 and snapshot contents remain unchanged after export',async()=>{
  const db=await openVault();assert.equal(db.version,1);db.close();
  const snapshot={id:'legacy',createdAt:'2026-01-01',status:'partial',entries:[{chatId:'A',hash:'h'}],errors:[]};
  const revision={key:'A:h',chatId:'A',hash:'h',raw:{title:'old',mapping:{}}};
  await putOne(STORE.snapshots,snapshot);await putOne(STORE.revisions,revision);
  const out=output();await writeZip64(snapshotFiles(snapshot),out.sink,await createZipDirectory());
  assert.deepEqual(await readOne(STORE.snapshots,'legacy'),snapshot);
  assert.deepEqual(await readOne(STORE.revisions,'A:h'),revision);
  const scanned=[];for await(const s of scanStore(STORE.snapshots))scanned.push(s.id);assert.deepEqual(scanned,['legacy']);
  await putOne(STORE.snapshots,{...snapshot,id:'new-empty',createdAt:'2026-02-01',entries:[]});
  const summary=await snapshotSummary();assert.equal(summary.latest.id,'new-empty');assert.equal(summary.downloadable.id,'legacy');assert.equal(summary.count,2);
});
