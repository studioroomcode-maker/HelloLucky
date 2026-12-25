import { device, modules } from './journalFs.mts';

type Find = import('../../src/services/findsStore.ts').Find;
type Sharing = typeof import('../../src/services/sharing.ts') & {
  retryShareQueue?: () => Promise<unknown>;
};
type FindsStore = typeof import('../../src/services/findsStore.ts');

type Pin = {
  id: string;
  user_id: string;
  has_photo: boolean;
  hidden?: boolean;
};

type Request = {
  operation: string;
  uid: string | null;
  targets?: string[];
  online: boolean;
};

const sessionKey = 'fake-session';

export function createFakeSharing({ owner, pins, objects, finds = [], protectedPaths = [] }: {
  owner: string;
  pins: Pin[];
  objects: [string, string][];
  finds?: Find[];
  protectedPaths?: string[];
}) {
  const remotePins = new Map(pins.map((pin) => [pin.id, { hidden: false, ...pin }]));
  const remoteObjects = new Map(objects);
  const protectedObjects = new Set(protectedPaths);
  const retirements = new Map<string, string | null>();
  const receipts = new Map<string, { pin: string | null; matched: boolean; paths: string[] }>();
  const requests: Request[] = [];
  const prepared=new Set<string>();
  const letters=new Map<string,string>();
  const payloads:Record<string,unknown>[]=[];
  const local = device();
  const photosPath = `${local.fs.documentDirectory}finds/`;
  const localStorage = new Map<string, string>([[sessionKey, owner]]);
  let online = true;
  let beforeRequest: ((request: Request) => void | Promise<void>) | undefined;

  const storage = {
    getItem: async (key: string) => localStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => { localStorage.set(key, value); },
    removeItem: async (key: string) => { localStorage.delete(key); },
  };
  const activeUser = () => localStorage.get(sessionKey) ?? null;
  function retire(pin: Pin) {
    const path = `${pin.user_id}/${pin.id}.jpg`;
    retirements.set(`${pin.user_id}/${pin.id}`, pin.has_photo && !protectedObjects.has(path) ? path : null);
    remotePins.delete(pin.id);
  }

  function canRemove(uid: string | null, path: string) {
    return uid !== null && path.startsWith(`${uid}/`) && [...retirements.values()].includes(path);
  }

  async function request<T>(operation: string, run: (uid: string | null) => T, targets?: string[]) {
    const event = { operation, uid: activeUser(), targets, online };
    requests.push(event);
    try {
      await beforeRequest?.(event);
      if (!online) throw new Error('Fake Supabase is offline');
      return { data: run(event.uid), error: null };
    } catch (error) {
      return { data: null, error };
    }
  }

  function query(action: 'select' | 'delete') {
    const filters: [string, unknown][] = [];
    let first = 0;
    let last = Infinity;
    let returnRows = action === 'select';
    const builder = {
      eq(key: string, value: unknown) { filters.push([key, value]); return builder; },
      select() { returnRows = true; return builder; },
      order() { return builder; },
      range(start: number, end: number) { first = start; last = end; return builder; },
      then<TResult, TError>(
        resolve: (result: Awaited<ReturnType<typeof execute>>) => TResult,
        reject: (error: unknown) => TError,
      ) { return execute().then(resolve, reject); },
    };

    function execute() {
      return request(`pins.${action}`, (uid) => {
        const matching = [...remotePins.values()].filter((row) =>
          row.user_id === uid && filters.every(([key, value]) => Reflect.get(row, key) === value));
        const selected = matching.slice(first, last + 1);
        if (action === 'delete') selected.forEach(retire);
        return returnRows ? selected : null;
      }, filters.map(([, value]) => String(value)));
    }

    return builder;
  }

  const client = {
    rpc(name: string, args: { p_owner_id: string; p_operation_id: string; p_pin_id?: string | null;p_id?:string;p_has_photo?:boolean }) {
      payloads.push({name,...args});
      return request(name, (uid) => {
        if (!uid||args.p_owner_id&&uid !== args.p_owner_id) throw new Error('Fake withdrawal session mismatch');
        const key = `${uid}/${args.p_operation_id}`;
        if(name==='prepare_map_pin'){prepared.add(key);return args.p_id;}
        if(name==='publish_map_pin'&&prepared.has(key)){
          remotePins.set(args.p_id!,{id:args.p_id!,user_id:uid,has_photo:!!args.p_has_photo,hidden:false});
          return args.p_id;
        }
        if(name==='cancel_map_post'){
          prepared.delete(key);
          if(!remotePins.has(args.p_id!))retirements.set(uid+'/'+args.p_id,null);
          return args.p_id;
        }
        if(name==='get_lucky_letter_send_receipt')return letters.get(key)??null;
        if(name==='send_lucky_letter_once'){
          letters.set(key,args.p_operation_id);return args.p_operation_id;
        }
        if(name==='open_letter'||name==='ack_my_thanks'||name==='thank_letter')return null;
        if(name==='list_my_thanks')return [{letter:'letter1'}];
        const previous = receipts.get(key);
        if (name === 'confirm_map_pin_withdrawal') {
          if (!previous) throw new Error('Fake withdrawal receipt missing');
          const pendingPaths = previous.paths.filter((path) => remoteObjects.has(path));
          return { pendingPaths, complete: previous.matched && pendingPaths.length === 0 };
        }
        if (name !== 'withdraw_map_pins') throw new Error(`Unexpected fake RPC: ${name}`);

        const pin = args.p_pin_id ?? null;
        if (previous) {
          if (previous.pin !== pin) throw new Error('Fake withdrawal operation mismatch');
          return { matched: previous.matched, paths: previous.paths };
        }
        [...remotePins.values()].filter((row) => row.user_id === uid && (!pin || row.id === pin)).forEach(retire);
        const matched = !pin || retirements.has(`${uid}/${pin}`);
        const paths = [...retirements].flatMap(([id, path]) =>
          path && id.startsWith(`${uid}/`) && (!pin || id === `${uid}/${pin}`) && remoteObjects.has(path) ? [path] : []);
        receipts.set(key, { pin, matched, paths });
        return { matched, paths };
      }, [args.p_owner_id, args.p_operation_id, ...(args.p_pin_id ? [args.p_pin_id] : [])]);
    },
    auth: {
      async getSession() {
        const uid = activeUser();
        return { data: { session: uid ? { user: { id: uid } } : null }, error: null };
      },
      signInAnonymously() {
        return request('auth.signInAnonymously', () => {
          const id = 'unexpected-anonymous-user';
          localStorage.set(sessionKey, id);
          return { user: { id } };
        });
      },
    },
    from(table: string) {
      if (table !== 'shared_finds') throw new Error(`Unexpected fake table: ${table}`);
      return { select: () => query('select'), delete: () => query('delete') };
    },
    storage: {
      from(bucket: string) {
        if (bucket !== 'clovers') throw new Error(`Unexpected fake bucket: ${bucket}`);
        return {
          list: (folder: string, { limit, offset = 0 }: { limit: number; offset?: number }) =>
            request('storage.list', (uid) => [...remoteObjects.keys()]
              .filter((path) => uid === folder && path.startsWith(`${folder}/`))
              .slice(offset, offset + limit).map((path) => ({ name: path.slice(folder.length + 1) })), [folder]),
          remove: (paths: string[]) => request('storage.remove', (uid) => paths
            .filter((path) => canRemove(uid, path) && remoteObjects.delete(path))
            .map((name) => ({ name })), paths),
        };
      },
    },
  };

  const stubs = {
    ...local.native,
    'react-native-url-polyfill/auto': {},
    '@react-native-async-storage/async-storage': storage,
    '@supabase/supabase-js': { createClient: () => client },
    'expo-localization': { getCalendars: () => [] },
    '../config/backend': { BACKEND: { url: 'https://sharing-test.invalid', anonKey: 'fake-key' } },
    './location': { cityCenter: () => undefined },
  };

  local.disk.clear();
  local.disk.set(local.main, JSON.stringify({ version: 1, finds, settings: {} }));
  for (const find of finds) {
    local.disk.set(find.photoUri, 'journal-original');
    if (find.cloverUri) local.disk.set(find.cloverUri, 'journal-crop');
  }

  return {
    payloads,letters,
    pins: remotePins,
    objects: remoteObjects,
    requests,
    photosPath,
    local,
    localStorage,
    setOnline(value: boolean) { online = value; },
    useUser(uid: string) { localStorage.set(sessionKey, uid); },
    beforeRequest(hook: typeof beforeRequest) { beforeRequest = hook; },
    stagePhoto(name: string) {
      const stagedDir = `${local.fs.cacheDirectory}restore/`;
      local.disk.set(`${stagedDir}${name}`, 'restored-original');
      return stagedDir;
    },
    restart() {
      const load = modules(stubs);
      return {
        fresh:load('src/services/newCapture') as typeof import('../../src/services/newCapture.ts'),
        sharing: load('src/services/sharing') as Sharing,
        journal: load('src/services/findsStore') as FindsStore,
      };
    },
  };
}
