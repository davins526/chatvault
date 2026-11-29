import {rmSync} from 'node:fs';
// Fixed build-output directory only; removes obsolete offscreen bundles on rebuild.
rmSync(new URL('../dist/',import.meta.url),{recursive:true,force:true});
