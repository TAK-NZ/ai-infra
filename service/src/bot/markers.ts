import { buildMarker, resolveCotType } from '../tak/cot.js';

export const MARKER_TOOL = 'create_tak_map_marker';

export interface MarkerDeps {
  /** Device uid of the requester. The marker is routed to this device only. */
  destUid: string;
  send: (xml: string) => boolean;
  now?: () => Date;
}

function result(status: 'success' | 'failure', report: string): string {
  return JSON.stringify({ status, report });
}

function coordinate(value: string | undefined, limit: number): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= limit ? parsed : undefined;
}

/**
 * The `create_tak_map_marker` tool. Returns the JSON text `{status, report}` the agent gets back.
 * The marker goes to the requester's device uid, not to every member of the bot's groups.
 */
export function createMarker(params: Record<string, string>, deps: MarkerDeps): string {
  const type = params.type ?? '';
  const cotType = resolveCotType(type);
  if (cotType === undefined) return result('failure', `Invalid CotType: ${type}`);
  const callsign = params.callsign?.trim() ?? '';
  if (callsign === '') return result('failure', 'A callsign is required');
  const lat = coordinate(params.lat, 90);
  const lon = coordinate(params.lon, 180);
  if (lat === undefined || lon === undefined) return result('failure', `Invalid coordinates: lat ${params.lat ?? ''}, lon ${params.lon ?? ''}`);

  const xml = buildMarker({ type: cotType, callsign, lat, lon, iconsetpath: params.iconsetpath || undefined, destUid: deps.destUid }, deps.now?.());
  if (!deps.send(xml)) return result('failure', 'Unable to create marker');
  return result('success', `Created a marker of type: ${type}, callsign: ${callsign}, at lat: ${params.lat}, lon: ${params.lon}`);
}
