import 'fake-indexeddb/auto';
import {mkdir,open} from 'node:fs/promises';
import {writeZip64,textBytes} from '../dist/zip.js';
import {createZipDirectory} from '../dist/zip-directory.js';
await mkdir('test-results',{recursive:true});
const file=await open('test-results/zip64-fixture.zip','w');
async function* entries(){
  yield {name:'кириллица/😀.txt',data:textBytes('Привет, ZIP64! 😀\n')};
  yield {name:'empty',data:textBytes('')};
  async function* large(){for(let i=0;i<128;i++)yield new Uint8Array(65536).fill(i);}
  yield {name:'chunks.bin',data:large()};
}
await writeZip64(entries(),{
  async write(bytes){let at=0;while(at<bytes.length){const {bytesWritten}=await file.write(bytes,at);if(!bytesWritten)throw Error('short write');at+=bytesWritten;}},
  async close(){await file.close();},async abort(){await file.close();}
},await createZipDirectory());
console.log('Wrote test-results/zip64-fixture.zip (8 MiB streamed fixture, not a 100 GB test)');
