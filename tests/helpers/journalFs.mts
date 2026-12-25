import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

// Transpile the app module itself. An unstubbed native dependency fails closed.
const cache = new Map<string, string>();
export function modules(overrides: Record<string, any>) {
  const seen = new Map<string, any>();
  function load(file: string): any {
    const absolute = resolve(file.endsWith('.ts') ? file : file+'.ts');
    if (seen.has(absolute)) return seen.get(absolute);
    if (!cache.has(absolute)) cache.set(absolute, ts.transpileModule(readFileSync(absolute, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText);
    const api = {};
    seen.set(absolute, api);
    const get = (name: string) => {
      if (Object.hasOwn(overrides, name)) return overrides[name];
      if (name.startsWith('.')) return load(resolve(absolute, '..', name));
      if (name.startsWith('@noble/hashes/')) return createRequire(import.meta.url)(name);
      throw new Error('Unexpected dependency '+name);
    };
    new Function('exports','require',cache.get(absolute)!)(api,get);
    return api;
  }
  return load;
}
export const photo = 'file:///doc/finds/a.jpg';
export const fixture = (id='a') => ({version:1,settings:{},finds:[{id,createdAt:'2026-01-01T00:00:00Z',photoUri:'file:///doc/finds/'+id+'.jpg',note:'행운 🍀',aiDetected:true}]});
export function device() {
  const disk = new Map<string,string>();
  const main = 'file:///doc/hellolucky.json';
  disk.set(main,JSON.stringify(fixture()));
  disk.set(photo,'old');
  const history:string[] = [];
  let fault: ((op:string,path:string)=>void|Promise<void>)|undefined;
  async function step(op:string,path:string) {history.push(op+' '+path);await fault?.(op,path);}
  const fs = {
    documentDirectory:'file:///doc/',cacheDirectory:'file:///cache/',
    async getInfoAsync(path:string) {await step('stat',path);return {exists:disk.has(path),size:disk.get(path)?.length};},
    async readAsStringAsync(path:string) {await step('read',path); if(!disk.has(path))throw Error('missing');return disk.get(path)!;},
    async writeAsStringAsync(path:string,text:string) {await step('write',path);disk.set(path,text);},
    async makeDirectoryAsync(path:string) {await step('mkdir',path);},
    async readDirectoryAsync(path:string) {await step('list',path);return [...disk.keys()].filter(k=>k.startsWith(path)).map(k=>k.slice(path.length));},
    async deleteAsync(path:string) {await step('delete',path);for(const k of disk.keys())if(k===path||k.startsWith(path.endsWith('/')?path:path+'/'))disk.delete(k);},
    async copyAsync({from,to}:{from:string;to:string}) {await step('copy',to);if(!disk.has(from))throw Error('missing');disk.set(to,disk.get(from)!);},
    async moveAsync({from,to}:{from:string;to:string}) {
      await step('move',to);
      const entries = [...disk].filter(([k])=>k===from||(from.endsWith('/')&&k.startsWith(from)));
      if (!entries.length || disk.has(to)) throw Error('move failed');
      for (const [k,v] of entries) {disk.set(to+k.slice(from.length),v);disk.delete(k);}
      await step('moved',to);
    },
  };
  const native = {react:{useSyncExternalStore:(_:any,snapshot:any)=>snapshot()},'expo-file-system/legacy':fs};
  return {disk,main,history,fs,native,interrupt(fn?:typeof fault){fault=fn;},store:()=>modules(native)('src/services/findsStore')};
}
