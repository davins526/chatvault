import {spawnSync} from 'node:child_process';
import {chmodSync,readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const {path7za}=createRequire(import.meta.url)('7zip-bin');
if(process.platform!=='win32')chmodSync(path7za,0o755);
function run(command,args){const r=spawnSync(command,args,{stdio:'inherit'});if(r.error)throw r.error;if(r.status!==0)throw Error(`${command} exited ${r.status}`);}
for(const file of ['test-results/zip64-fixture.zip','test-results/browser-export.zip']){
  if(!readFileSync(file).length)throw Error('Empty archive fixture');
  run(path7za,['t',file]);
  if(process.platform==='linux')run('unzip',['-t',file]);
}
run(process.platform==='win32'?'python':'python3',['scripts/verify-archives.py']);
