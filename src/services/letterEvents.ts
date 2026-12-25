import { durable, serial } from './durable';
import { journalGeneration, mutateJournal, type Settings, type Counter } from './findsStore';

type Completion = {
  operationId: string;
  owner: string;
  generation: string;
  channel: 'friend' | 'stranger' | 'relay';
  findId?: string;
  chainId?: string;
};
export function completeSend(c: Completion) {
  const key = c.owner + '/send/' + c.operationId;
  return mutateJournal(
    'send',
    (d) => {
      const s = d.settings,
        events = s.events ?? {};
      if (events[key]) return d;
      const record = c.findId ? d.finds.find((f) => f.id === c.findId) : undefined;
      if (c.channel !== 'relay' && (!record || record.privateOnly || record.luckSent)) return d;
      if (c.channel === 'stranger' && !c.chainId) throw Error('Missing chain');
      const settings = {
        ...s,
        events: { ...events, [key]: true as const },
        sentLuck: s.sentLuck + 1,
        relayed: s.relayed + Number(c.channel === 'relay'),
      };
      if (c.channel === 'stranger' && record && c.chainId) {
        settings.journeyFinds = { ...s.journeyFinds, [c.chainId]: record.id };
        settings.journeyOwners = { ...s.journeyOwners, [c.chainId]: c.owner };
      }
      return { ...d, settings, finds: d.finds.map((f) => (f === record ? { ...f, luckSent: true } : f)) };
    },
    c.generation,
  );
}

export async function letterEvent(
  owner: string,
  id: string,
  kind: 'opened' | 'thanks' | 'sentThanks',
  generation: string,
  home = false,
  thanks?: NonNullable<Settings['pendingThanks']>[string],
) {
  const key = owner + '/' + kind + '/' + id;
  const counter: Counter = kind === 'opened' ? 'receivedLuck' : kind === 'thanks' ? 'thanksGot' : 'thanksGiven';
  let changed = false;
  await mutateJournal(
    'letter event',
    (d) => {
      const s = d.settings;
      if (s.events?.[key]) return d;
      changed = true;
      const pendingThanks = thanks ? { ...s.pendingThanks, [key]: thanks } : s.pendingThanks;
      return {
        ...d,
        settings: {
          ...s,
          pendingThanks,
          events: { ...s.events, [key]: true },
          [counter]: s[counter] + 1,
          homecomings: s.homecomings + Number(kind === 'opened' && home),
        },
      };
    },
    generation,
  );
  return changed;
}

export type Delivery = {
  op: string;
  owner: string;
  generation: string;
  findId?: string;
  parent?: string;
  message: number;
  card: number;
  nickname: number;
  photo: boolean;
  chain?: string;
  submitted?: boolean;
};
const box = durable<Delivery[]>('delivery-ops', (raw) => {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.some((d) => !d.op || !d.owner || !d.generation || !(d.findId || d.parent)))
    throw Error('Invalid deliveries');
  return rows;
});
export const deliver = serial();
export async function outbox(change?: (rows: Delivery[]) => Delivery[]) {
  const saved = await box.open(),
    rows = saved?.value ?? [];
  if (!change) return rows;
  return (await box.write((saved?.revision ?? 0) + 1, change(rows))).value;
}
export async function recordDelivery(job: Delivery, id: string) {
  if (journalGeneration() === job.generation) {
    await completeSend({
      operationId: job.parent ?? job.op,
      owner: job.owner,
      generation: job.generation,
      channel: job.parent ? 'relay' : 'stranger',
      findId: job.findId,
      chainId: id,
    });
  }
  await outbox((rows) => rows.filter((r) => r.op !== job.op));
}
