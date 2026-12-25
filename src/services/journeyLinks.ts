import type { Settings, Find } from './findsStore';

/** Only server-confirmed journeys for the active owner can open from a local record. */
export function linkedJourneys(
  find: Find,
  owner: string | undefined,
  settings: Settings,
  journeys: readonly { chain: string; updated_at: string; started_by_me: boolean; came_home: boolean }[],
) {
  if (!owner || find.privateOnly) return [];
  return journeys
    .filter(
      (j) =>
        j.started_by_me &&
        !j.chain.startsWith('sample-') &&
        settings.journeyFinds[j.chain] === find.id &&
        settings.journeyOwners?.[j.chain] === owner,
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
