import { HassEntity, HomeAssistant } from './types';
import { localize } from './localize';
import { OpeningStatusResult } from './utils';

export const TANKERKOENIG_PLATFORM = 'tankerkoenig';
export const OSSERVAPREZZI_PLATFORM = 'osservaprezzi_carburanti';
export const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set([TANKERKOENIG_PLATFORM, OSSERVAPREZZI_PLATFORM]);

export const TANKERKOENIG_DEFAULT_FUELS = ['diesel', 'e10', 'e5'] as const;
export const OSSERVAPREZZI_FUEL_PRIORITY = ['benzina', 'gasolio', 'gpl', 'metano'] as const;

export type StationProvider = 'tankerkoenig' | 'osservaprezzi_carburanti';

export interface FuelEntityInfo {
  entityId: string;
  fuelKey: string;
  fuelName: string;
  fuelSlug: string;
  serviceMode?: 'self' | 'served';
}

export interface ParsedAddress {
  street?: string;
  postcode?: string;
  city?: string;
}

const FUEL_ACRONYMS = new Set(['GPL', 'GNL', 'LNG', 'CNG', 'HVO', 'E5', 'E10', 'B7', 'B10']);
const SPECIAL_FUEL_NAMES: Record<string, string> = {
  hvolution: 'HVOlution',
  'l-gnc': 'L-GNC',
  l_gnc: 'L-GNC',
};

/**
 * Normalizes a fuel name into an identifier slug matching `osservaprezzi_carburanti`.
 */
export function slugifyFuelName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Normalizes a configured fuel key, mapping legacy/Italian `_servito` suffix to `_served`.
 */
export function normalizeFuelKey(key: string): string {
  const normalized = key.trim().toLowerCase();
  if (normalized.endsWith('_servito')) {
    return `${normalized.slice(0, -'_servito'.length)}_served`;
  }
  return normalized;
}

/**
 * Extracts normalized fuel metadata from a Tankerkönig or Osservaprezzi fuel price entity.
 */
export function extractFuelInfo(entityId: string, stateObj: HassEntity): FuelEntityInfo | null {
  const attrs = stateObj.attributes;
  const fuelType = attrs.fuel_type;
  if (fuelType === 'e5' || fuelType === 'e10' || fuelType === 'diesel') {
    return {
      entityId,
      fuelKey: fuelType,
      fuelName: fuelType === 'diesel' ? 'Diesel' : fuelType.toUpperCase(),
      fuelSlug: fuelType,
    };
  }

  if (
    entityId.startsWith('sensor.') &&
    typeof attrs.fuel_type_name === 'string' &&
    (attrs.service_mode === 'self' || attrs.service_mode === 'served')
  ) {
    const fuelSlug = slugifyFuelName(attrs.fuel_type_name);
    if (!fuelSlug) return null;
    const serviceMode = attrs.service_mode;
    return {
      entityId,
      fuelKey: `${fuelSlug}_${serviceMode}`,
      fuelName: attrs.fuel_type_name.trim(),
      fuelSlug,
      serviceMode,
    };
  }

  return null;
}

/**
 * Identifies Osservaprezzi open/closed binary sensors (distinct from service diagnostic binary sensors).
 */
export function isOsservaprezziStatusEntity(entityId: string, stateObj: HassEntity): boolean {
  return entityId.startsWith('binary_sensor.') && 'today_schedule_status' in stateObj.attributes;
}

/**
 * Identifies Osservaprezzi station location sensors carrying station address and coordinates.
 */
export function isOsservaprezziLocationEntity(entityId: string, stateObj: HassEntity): boolean {
  return (
    entityId.startsWith('sensor.') &&
    'station_address' in stateObj.attributes &&
    !('fuel_type_name' in stateObj.attributes)
  );
}

/**
 * Identifies Osservaprezzi next schedule transition timestamp sensors.
 */
export function isOsservaprezziNextChangeEntity(entityId: string, stateObj: HassEntity): boolean {
  return (
    entityId.startsWith('sensor.') &&
    stateObj.attributes.device_class === 'timestamp' &&
    typeof stateObj.attributes.change_type === 'string'
  );
}

/**
 * Returns true when a device ID belongs to the Osservaprezzi Hub / Market Summary device rather than a station.
 */
export function isOsservaprezziHubDevice(hass: HomeAssistant, deviceId: string, deviceEntityIds?: string[]): boolean {
  const device = hass.devices?.[deviceId];
  if (
    device?.identifiers?.some(
      ([domain, identifier]) =>
        domain === OSSERVAPREZZI_PLATFORM && (identifier === 'hub' || identifier === 'market_summary'),
    )
  ) {
    return true;
  }

  const entityIds =
    deviceEntityIds ??
    Object.entries(hass.entities ?? {})
      .filter(([, entry]) => entry.device_id === deviceId)
      .map(([entityId]) => entityId);

  for (const entityId of entityIds) {
    const stateObj = hass.states?.[entityId];
    if (!stateObj) continue;
    if (
      extractFuelInfo(entityId, stateObj) ||
      isOsservaprezziStatusEntity(entityId, stateObj) ||
      isOsservaprezziLocationEntity(entityId, stateObj) ||
      isOsservaprezziNextChangeEntity(entityId, stateObj)
    ) {
      return false;
    }
  }

  for (const entityId of entityIds) {
    const stateObj = hass.states?.[entityId];
    if (stateObj && 'stations_compared' in stateObj.attributes) {
      return true;
    }
  }

  if (device?.model === 'Osservaprezzi Carburanti' && device?.manufacturer === 'MIMIT') {
    return true;
  }

  return false;
}

/**
 * Returns true if the given device ID belongs to a supported fuel station (excluding the Osservaprezzi Hub).
 */
export function isSupportedStationDevice(hass: HomeAssistant, deviceId: string): boolean {
  const entityEntries = Object.entries(hass.entities ?? {}).filter(([, entry]) => entry.device_id === deviceId);
  if (entityEntries.length === 0) return false;

  if (entityEntries.some(([, entry]) => entry.platform === TANKERKOENIG_PLATFORM)) {
    return true;
  }

  if (entityEntries.some(([, entry]) => entry.platform === OSSERVAPREZZI_PLATFORM)) {
    return !isOsservaprezziHubDevice(
      hass,
      deviceId,
      entityEntries.map(([entityId]) => entityId),
    );
  }

  return false;
}

/**
 * Lists all unique station device IDs across supported integrations (excluding the Osservaprezzi Hub).
 */
export function getSupportedStationDeviceIds(hass: HomeAssistant): string[] {
  const deviceIds = new Set<string>();
  for (const entry of Object.values(hass.entities ?? {})) {
    if (entry.device_id && entry.platform && SUPPORTED_PLATFORMS.has(entry.platform)) {
      deviceIds.add(entry.device_id);
    }
  }
  return Array.from(deviceIds).filter((deviceId) => isSupportedStationDevice(hass, deviceId));
}

/**
 * Computes default fuel keys to display when `fuel_types` is not explicitly configured.
 * For Osservaprezzi stations, picks Self when available, otherwise Served, without duplicating the same fuel.
 */
export function computeDefaultFuelTypes(
  stations: Array<{ provider: StationProvider; fuels: Record<string, FuelEntityInfo> }>,
): string[] {
  const hasTankerkoenig = stations.some((s) => s.provider === TANKERKOENIG_PLATFORM);
  const osservaprezziStations = stations.filter((s) => s.provider === OSSERVAPREZZI_PLATFORM);

  if (osservaprezziStations.length === 0) {
    return [...TANKERKOENIG_DEFAULT_FUELS];
  }

  const fuelsBySlug = new Map<string, { hasSelf: boolean; hasServed: boolean }>();
  for (const station of osservaprezziStations) {
    for (const fuel of Object.values(station.fuels)) {
      const entry = fuelsBySlug.get(fuel.fuelSlug) ?? { hasSelf: false, hasServed: false };
      if (fuel.serviceMode === 'self') entry.hasSelf = true;
      else if (fuel.serviceMode === 'served') entry.hasServed = true;
      fuelsBySlug.set(fuel.fuelSlug, entry);
    }
  }

  const priorityIndex = (slug: string): number => {
    const idx = OSSERVAPREZZI_FUEL_PRIORITY.indexOf(slug as (typeof OSSERVAPREZZI_FUEL_PRIORITY)[number]);
    return idx === -1 ? OSSERVAPREZZI_FUEL_PRIORITY.length : idx;
  };

  const sortedSlugs = Array.from(fuelsBySlug.keys()).sort((a, b) => {
    const diff = priorityIndex(a) - priorityIndex(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const osservaprezziDefaults = sortedSlugs.map((slug) => {
    const entry = fuelsBySlug.get(slug)!;
    return entry.hasSelf ? `${slug}_self` : `${slug}_served`;
  });

  if (hasTankerkoenig) {
    return [...TANKERKOENIG_DEFAULT_FUELS, ...osservaprezziDefaults];
  }

  return osservaprezziDefaults.length > 0 ? osservaprezziDefaults : [...TANKERKOENIG_DEFAULT_FUELS];
}

function humanizeFuelSlug(slug: string): string {
  if (SPECIAL_FUEL_NAMES[slug]) return SPECIAL_FUEL_NAMES[slug];
  return slug
    .split('_')
    .filter(Boolean)
    .map((part) => {
      if (SPECIAL_FUEL_NAMES[part]) return SPECIAL_FUEL_NAMES[part];
      const upper = part.toUpperCase();
      if (FUEL_ACRONYMS.has(upper)) return upper;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Formats a fuel label for display in the card header or editor selector.
 */
export function formatFuelLabel(
  fuelKey: string,
  fuelInfo: FuelEntityInfo | undefined,
  hass: HomeAssistant,
  context: 'card' | 'editor',
): string {
  const normalized = normalizeFuelKey(fuelKey);
  if (normalized === 'e5' || normalized === 'e10' || normalized === 'diesel') {
    if (context === 'editor') {
      return localize(hass, `component.tankerkoenig-card.editor.fuel_type_options.${normalized}`);
    }
    return normalized === 'diesel' ? 'Diesel' : normalized.toUpperCase();
  }

  let mode: 'self' | 'served' | undefined = fuelInfo?.serviceMode;
  let baseSlug = fuelInfo?.fuelSlug;

  if (!mode) {
    if (normalized.endsWith('_self')) {
      mode = 'self';
      baseSlug = normalized.slice(0, -'_self'.length);
    } else if (normalized.endsWith('_served')) {
      mode = 'served';
      baseSlug = normalized.slice(0, -'_served'.length);
    } else {
      baseSlug = normalized;
    }
  }

  const baseName = fuelInfo?.fuelName || humanizeFuelSlug(baseSlug || normalized);
  if (!mode) return baseName;

  const modeLabel = localize(hass, `component.tankerkoenig-card.card.service_mode_${mode}`);
  return `${baseName} ${modeLabel}`;
}

function capitalizeItalian(str: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/(?:^|\s|["'([{]|-)+\S/g, (match) => match.toUpperCase())
    .replace(/\(([a-z]{2})\)/gi, (_, code: string) => `(${code.toUpperCase()})`);
}

function formatMunicipality(municipality?: string, province?: string): string | undefined {
  if (!municipality?.trim()) return undefined;
  const city = capitalizeItalian(municipality.trim());
  const prov = province?.trim().toUpperCase();
  return prov ? `${city} (${prov})` : city;
}

/**
 * Parses MIMIT Osservaprezzi `station_address` strings into street, postcode and city parts.
 */
export function parseOsservaprezziAddress(
  rawAddress?: string,
  municipality?: string,
  province?: string,
): ParsedAddress {
  const trimmed = rawAddress?.trim();
  if (!trimmed) {
    return { city: formatMunicipality(municipality, province) };
  }

  // Standard MIMIT format: "BORGHESANO LUCCHESE 2 - 00146 ROMA (RM)"
  const dashMatch = trimmed.match(/^(.*?)\s*-\s*(\d{5})\s+(.+)$/);
  if (dashMatch) {
    return {
      street: capitalizeItalian(dashMatch[1].trim()),
      postcode: dashMatch[2],
      city: capitalizeItalian(dashMatch[3].trim()),
    };
  }

  // Format with CAP without dash: "BORGHESANO LUCCHESE 2 00146" or "VIA ROMA 1 00100 ROMA"
  const capMatch = trimmed.match(/^(.*?)\s+(\d{5})(?:\s+(.*))?$/);
  if (capMatch) {
    const cityPart = capMatch[3]?.trim() ? capitalizeItalian(capMatch[3].trim()) : undefined;
    return {
      street: capitalizeItalian(capMatch[1].trim()),
      postcode: capMatch[2],
      city: cityPart ?? formatMunicipality(municipality, province),
    };
  }

  // Plain address without CAP: append municipality only when not already contained in the string.
  const mun = municipality?.trim();
  const hasMunicipality = mun ? trimmed.toLowerCase().includes(mun.toLowerCase()) : false;
  return {
    street: capitalizeItalian(trimmed),
    city: hasMunicipality ? undefined : formatMunicipality(municipality, province),
  };
}

/**
 * Maps an Osservaprezzi `StationNextChangeSensor` state/attributes to an `OpeningStatusResult`
 * compatible with the card's badge rendering pipeline.
 */
export function getOpeningStatusFromNextChange(
  nextChangeStateObj: HassEntity,
  isOpen: boolean | undefined,
  now: Date = new Date(),
): OpeningStatusResult {
  const fallbackStatus: OpeningStatusResult['status'] =
    isOpen === false ? 'closed' : isOpen === true ? 'open' : 'unknown';
  const changeType = nextChangeStateObj.attributes.change_type;

  if (changeType === 'no_schedule' || changeType === 'no_opening') {
    return { status: fallbackStatus };
  }

  const targetDate = new Date(nextChangeStateObj.state);
  if (Number.isNaN(targetDate.getTime())) {
    return { status: fallbackStatus };
  }

  const timeMinutes = targetDate.getHours() * 60 + targetDate.getMinutes();

  if (changeType === 'closes_at') {
    const diffMinutes = Math.round((targetDate.getTime() - now.getTime()) / 60000);
    if (diffMinutes >= 0 && diffMinutes <= 60) {
      return { status: 'closing_soon', timeMinutes, minutesLeft: diffMinutes };
    }
    if (diffMinutes > 60) {
      return { status: 'open', timeMinutes };
    }
    return { status: fallbackStatus };
  }

  if (changeType === 'opens_at') {
    const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfTarget = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const dayDiff = Math.round((startOfTarget.getTime() - startOfNow.getTime()) / (24 * 60 * 60 * 1000));

    let dayLabel: string | undefined;
    if (dayDiff === 0) dayLabel = 'today';
    else if (dayDiff === 1) dayLabel = 'tomorrow';
    else if (dayDiff >= 2 && dayDiff <= 6) dayLabel = String(targetDate.getDay());
    else return { status: 'closed' };

    return { status: 'opening_soon', timeMinutes, dayLabel };
  }

  return { status: fallbackStatus };
}
