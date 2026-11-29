// Streaming STORE ZIP64. PKWARE APPNOTE 4.3/4.5.3. No archive-sized buffers.
export const CHUNK_SIZE = 64 * 1024;
const MAX64 = 0xffffffffffffffffn;
const encoder = new TextEncoder();
export interface ZipEntry { name: string; data: AsyncIterable<Uint8Array> }
export interface ZipSink {
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason: unknown): Promise<void>;
}
// Production implementation is disk-backed, including duplicate-name detection.
export interface ZipDirectory {
  add(name: string, record: Uint8Array): Promise<void>;
  records(): AsyncIterable<Uint8Array>;
  dispose(): Promise<void>;
}
export type ZipProgress = {bytes: bigint; files: bigint; name: string; phase: 'files'|'directory'|'commit'};
function u64(view: DataView, at: number, value: bigint): void {
  if (value < 0n || value > MAX64) throw Error('ZIP64 integer overflow');
  view.setBigUint64(at, value, true);
}
const crcTable = Uint32Array.from({length:256}, (_, i) => {
  let c=i; for(let j=0;j<8;j++) c=c&1 ? (c>>>1)^0xedb88320 : c>>>1; return c>>>0;
});
export function updateCrc32(crc: number, bytes: Uint8Array): number {
  for(const byte of bytes) crc=(crc>>>8)^crcTable[(crc^byte)&255];
  return crc>>>0;
}
function nameBytes(name: string): Uint8Array {
  const bytes=encoder.encode(name);
  if(!name || bytes.length>65535 || /[\\\x00-\x1f:]/.test(name) || name.startsWith('/') ||
    name.split('/').some(part=>!part || part==='.' || part==='..')) throw Error('Invalid ZIP path');
  return bytes;
}
export function localHeader(name: string): Uint8Array {
  const n=nameBytes(name), out=new Uint8Array(30+n.length+20), v=new DataView(out.buffer);
  v.setUint32(0,0x04034b50,true); v.setUint16(4,45,true);
  v.setUint16(6,0x808,true); // UTF-8 + data descriptor
  v.setUint16(12,33,true); // 1980-01-01, deterministic valid DOS date
  v.setUint32(18,0xffffffff,true); v.setUint32(22,0xffffffff,true);
  v.setUint16(26,n.length,true); v.setUint16(28,20,true); out.set(n,30);
  v.setUint16(30+n.length,1,true); v.setUint16(32+n.length,16,true);
  // ZIP64 unknown sizes are zero here; actual sizes follow in the descriptor.
  return out;
}
export function dataDescriptor(crc: number, size: bigint): Uint8Array {
  const out=new Uint8Array(24), v=new DataView(out.buffer);
  v.setUint32(0,0x08074b50,true); v.setUint32(4,crc,true);
  u64(v,8,size); u64(v,16,size); return out;
}
export function centralHeader(name: string, crc: number, size: bigint, offset: bigint): Uint8Array {
  const n=nameBytes(name), out=new Uint8Array(46+n.length+28), v=new DataView(out.buffer);
  v.setUint32(0,0x02014b50,true); v.setUint16(4,45,true); v.setUint16(6,45,true);
  v.setUint16(8,0x808,true); v.setUint16(14,33,true); v.setUint32(16,crc,true);
  v.setUint32(20,0xffffffff,true); v.setUint32(24,0xffffffff,true);
  v.setUint16(28,n.length,true); v.setUint16(30,28,true); v.setUint32(42,0xffffffff,true);
  out.set(n,46); const x=46+n.length;
  v.setUint16(x,1,true); v.setUint16(x+2,24,true);
  u64(v,x+4,size); u64(v,x+12,size); u64(v,x+20,offset); return out;
}
export function endRecords(count: bigint, size: bigint, start: bigint): Uint8Array {
  const out=new Uint8Array(98), v=new DataView(out.buffer);
  v.setUint32(0,0x06064b50,true); u64(v,4,44n);
  v.setUint16(12,45,true); v.setUint16(14,45,true);
  u64(v,24,count); u64(v,32,count); u64(v,40,size); u64(v,48,start);
  v.setUint32(56,0x07064b50,true); u64(v,64,start+size); v.setUint32(72,1,true);
  v.setUint32(76,0x06054b50,true);
  // Keep representable classic fields accurate as well. Older p7zip rejects
  // a small archive whose classic entry count is unconditionally saturated.
  const count16=count<0xffffn?Number(count):0xffff;
  v.setUint16(84,count16,true); v.setUint16(86,count16,true);
  v.setUint32(88,size<0xffffffffn?Number(size):0xffffffff,true);
  v.setUint32(92,start<0xffffffffn?Number(start):0xffffffff,true);
  return out;
}
async function* buffered(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let buffer=new Uint8Array(CHUNK_SIZE), used=0;
  for await(const bytes of source) {
    for(let at=0;at<bytes.length;) {
      const n=Math.min(CHUNK_SIZE-used,bytes.length-at);
      buffer.set(bytes.subarray(at,at+n),used);used+=n;at+=n;
      if(used===CHUNK_SIZE){yield buffer;buffer=new Uint8Array(CHUNK_SIZE);used=0;}
    }
  }
  if(used)yield buffer.subarray(0,used);
}
export async function writeZip64(entries: AsyncIterable<ZipEntry>, sink: ZipSink, directory: ZipDirectory,
  options: {signal?: AbortSignal; onProgress?: (p: ZipProgress)=>void; startOffset?: bigint} = {}): Promise<bigint> {
  let pos=options.startOffset??0n, files=0n, name='', phase: ZipProgress['phase']='files';
  let aborting: Promise<void>|undefined;
  const abort=(reason: unknown) => aborting??=Promise.resolve().then(()=>sink.abort(reason));
  const onAbort=()=>{void abort(options.signal?.reason).catch(()=>{});};
  const check=()=>options.signal?.throwIfAborted();
  const report=()=>options.onProgress?.({bytes:pos,files,name,phase});
  async function write(bytes: Uint8Array) {
    check(); await sink.write(bytes); pos+=BigInt(bytes.length); check(); report();
  }
  options.signal?.addEventListener('abort',onAbort,{once:true});
  try {
    check();
    for await(const entry of entries) {
      check(); name=entry.name; const offset=pos; let size=0n, crc=0xffffffff;
      await write(localHeader(name));
      for await(const chunk of buffered(entry.data)) {
        check();
        for(let at=0;at<chunk.length;at+=CHUNK_SIZE) {
          const part=chunk.subarray(at,at+CHUNK_SIZE);
          crc=updateCrc32(crc,part); size+=BigInt(part.length); await write(part);
        }
      }
      crc=(crc^0xffffffff)>>>0;
      await write(dataDescriptor(crc,size));
      await directory.add(name,centralHeader(name,crc,size,offset));
      files++; report();
    }
    check(); phase='directory'; name=''; report(); const start=pos;
    for await(const record of directory.records()) await write(record);
    await write(endRecords(files,pos-start,start));
    await directory.dispose(); check(); phase='commit'; report();
    await sink.close(); // The selected file is committed only here.
    return pos;
  } catch(error) {
    try { await abort(error); } catch { /* Preserve the source/write error. */ }
    throw error;
  } finally {
    options.signal?.removeEventListener('abort',onAbort);
    await directory.dispose().catch(()=>{});
  }
}
// Encode bounded slices; avoid splitting a surrogate pair at a chunk boundary.
export async function* textBytes(text: string): AsyncGenerator<Uint8Array> {
  for(let at=0;at<text.length;) {
    let end=Math.min(text.length,at+16384);
    if(end<text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
    yield encoder.encode(text.slice(at,end)); at=end;
  }
}
