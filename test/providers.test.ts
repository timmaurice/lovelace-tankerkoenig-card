import { describe, expect, it } from 'vitest';
import {
  OSSERVAPREZZI_PLATFORM,
  TANKERKOENIG_PLATFORM,
  computeDefaultFuelTypes,
  extractFuelInfo,
  formatFuelLabel,
  getOpeningStatusFromNextChange,
  getSupportedStationDeviceIds,
  isOsservaprezziHubDevice,
  isSupportedStationDevice,
  normalizeFuelKey,
  parseOsservaprezziAddress,
  slugifyFuelName,
} from '../src/providers';
import { HassEntity, HomeAssistant } from '../src/types';

function makeHass(overrides: Partial<HomeAssistant> = {}): HomeAssistant {
  return {
    localize: (key: string) => key,
    language: 'it',
    locale: {
      language: 'it',
      number_format: 'decimal_comma',
      time_format: '24',
    },
    states: {},
    entities: {},
    devices: {},
    callWS: async () => ({}) as never,
    ...overrides,
  };
}

function makeEntity(entityId: string, state: string, attributes: Record<string, unknown>): HassEntity {
  return {
    entity_id: entityId,
    state,
    attributes,
    last_changed: '2026-06-06T18:00:00Z',
    last_updated: '2026-06-06T18:00:00Z',
  };
}

describe('providers', () => {
  describe('slugifyFuelName & normalizeFuelKey', () => {
    it('slugifies Italian and special fuel names consistently', () => {
      expect(slugifyFuelName('Benzina')).toBe('benzina');
      expect(slugifyFuelName('Gasolio')).toBe('gasolio');
      expect(slugifyFuelName('HVOlution')).toBe('hvolution');
      expect(slugifyFuelName('L-GNC')).toBe('l_gnc');
      expect(slugifyFuelName('  Gasolio  Speciale ')).toBe('gasolio_speciale');
    });

    it('normalizes _servito suffix to _served', () => {
      expect(normalizeFuelKey('benzina_servito')).toBe('benzina_served');
      expect(normalizeFuelKey(' GPL_SERVITO ')).toBe('gpl_served');
      expect(normalizeFuelKey('benzina_self')).toBe('benzina_self');
      expect(normalizeFuelKey('E10')).toBe('e10');
    });
  });

  describe('extractFuelInfo', () => {
    it('extracts Tankerkönig fuels', () => {
      const entity = makeEntity('sensor.aral_e5', '1.899', { fuel_type: 'e5' });
      expect(extractFuelInfo('sensor.aral_e5', entity)).toEqual({
        entityId: 'sensor.aral_e5',
        fuelKey: 'e5',
        fuelName: 'E5',
        fuelSlug: 'e5',
      });
    });

    it('extracts Osservaprezzi fuels with service_mode', () => {
      const entity = makeEntity('sensor.eni_roma_benzina_self', '1.798', {
        fuel_type_name: 'Benzina',
        service_mode: 'self',
      });
      expect(extractFuelInfo('sensor.eni_roma_benzina_self', entity)).toEqual({
        entityId: 'sensor.eni_roma_benzina_self',
        fuelKey: 'benzina_self',
        fuelName: 'Benzina',
        fuelSlug: 'benzina',
        serviceMode: 'self',
      });
    });

    it('ignores MarketSummarySensor entities that lack fuel_type_name and service_mode', () => {
      const summary = makeEntity('sensor.osservaprezzi_carburanti_piu_economico_benzina', '1.719', {
        stations_compared: 3,
        service_mode: 'self',
      });
      expect(extractFuelInfo(summary.entity_id, summary)).toBeNull();
    });
  });

  describe('Hub exclusion and supported devices', () => {
    it('excludes the Osservaprezzi Hub device by identifiers or market summary attributes', () => {
      const hass = makeHass({
        devices: {
          'hub-dev': {
            id: 'hub-dev',
            name: 'Osservaprezzi Carburanti',
            identifiers: [[OSSERVAPREZZI_PLATFORM, 'hub']],
            manufacturer: 'MIMIT',
            model: 'Osservaprezzi Carburanti',
          },
          'hub-attr-dev': {
            id: 'hub-attr-dev',
            name: 'Osservaprezzi Carburanti',
          },
          'station-dev': {
            id: 'station-dev',
            name: 'Eni Via Roma',
            identifiers: [[OSSERVAPREZZI_PLATFORM, '54233']],
          },
          'tk-dev': {
            id: 'tk-dev',
            name: 'Aral',
          },
        },
        entities: {
          'sensor.hub_cheapest': {
            entity_id: 'sensor.hub_cheapest',
            device_id: 'hub-dev',
            platform: OSSERVAPREZZI_PLATFORM,
          },
          'sensor.hub_attr_cheapest': {
            entity_id: 'sensor.hub_attr_cheapest',
            device_id: 'hub-attr-dev',
            platform: OSSERVAPREZZI_PLATFORM,
          },
          'sensor.eni_benzina': {
            entity_id: 'sensor.eni_benzina',
            device_id: 'station-dev',
            platform: OSSERVAPREZZI_PLATFORM,
          },
          'sensor.aral_e5': {
            entity_id: 'sensor.aral_e5',
            device_id: 'tk-dev',
            platform: TANKERKOENIG_PLATFORM,
          },
        },
        states: {
          'sensor.hub_attr_cheapest': makeEntity('sensor.hub_attr_cheapest', '1.700', { stations_compared: 2 }),
          'sensor.eni_benzina': makeEntity('sensor.eni_benzina', '1.799', {
            fuel_type_name: 'Benzina',
            service_mode: 'self',
          }),
          'sensor.aral_e5': makeEntity('sensor.aral_e5', '1.899', { fuel_type: 'e5' }),
        },
      });

      expect(isOsservaprezziHubDevice(hass, 'hub-dev')).toBe(true);
      expect(isOsservaprezziHubDevice(hass, 'hub-attr-dev')).toBe(true);
      expect(isOsservaprezziHubDevice(hass, 'station-dev')).toBe(false);

      expect(isSupportedStationDevice(hass, 'hub-dev')).toBe(false);
      expect(isSupportedStationDevice(hass, 'hub-attr-dev')).toBe(false);
      expect(isSupportedStationDevice(hass, 'station-dev')).toBe(true);
      expect(isSupportedStationDevice(hass, 'tk-dev')).toBe(true);
      expect(getSupportedStationDeviceIds(hass).sort()).toEqual(['station-dev', 'tk-dev']);
    });
  });

  describe('computeDefaultFuelTypes', () => {
    it('returns Tankerkönig defaults when only Tankerkönig stations are configured', () => {
      expect(
        computeDefaultFuelTypes([
          {
            provider: TANKERKOENIG_PLATFORM,
            fuels: {
              e5: { entityId: 'sensor.a_e5', fuelKey: 'e5', fuelName: 'E5', fuelSlug: 'e5' },
            },
          },
        ]),
      ).toEqual(['diesel', 'e10', 'e5']);
    });

    it('picks Self fuels plus served-only fuels (GPL/Metano) in priority order without duplicating', () => {
      const defaults = computeDefaultFuelTypes([
        {
          provider: OSSERVAPREZZI_PLATFORM,
          fuels: {
            hvolution_self: {
              entityId: 'sensor.s_hvo',
              fuelKey: 'hvolution_self',
              fuelName: 'HVOlution',
              fuelSlug: 'hvolution',
              serviceMode: 'self',
            },
            gpl_served: {
              entityId: 'sensor.s_gpl',
              fuelKey: 'gpl_served',
              fuelName: 'GPL',
              fuelSlug: 'gpl',
              serviceMode: 'served',
            },
            benzina_served: {
              entityId: 'sensor.s_ben_srv',
              fuelKey: 'benzina_served',
              fuelName: 'Benzina',
              fuelSlug: 'benzina',
              serviceMode: 'served',
            },
            benzina_self: {
              entityId: 'sensor.s_ben_self',
              fuelKey: 'benzina_self',
              fuelName: 'Benzina',
              fuelSlug: 'benzina',
              serviceMode: 'self',
            },
            gasolio_self: {
              entityId: 'sensor.s_gas_self',
              fuelKey: 'gasolio_self',
              fuelName: 'Gasolio',
              fuelSlug: 'gasolio',
              serviceMode: 'self',
            },
            blue_diesel_self: {
              entityId: 'sensor.s_bd_self',
              fuelKey: 'blue_diesel_self',
              fuelName: 'Blue Diesel',
              fuelSlug: 'blue_diesel',
              serviceMode: 'self',
            },
          },
        },
      ]);

      expect(defaults).toEqual(['benzina_self', 'gasolio_self', 'gpl_served', 'blue_diesel_self', 'hvolution_self']);
    });

    it('combines defaults for mixed Tankerkönig and Osservaprezzi cards', () => {
      const defaults = computeDefaultFuelTypes([
        { provider: TANKERKOENIG_PLATFORM, fuels: {} },
        {
          provider: OSSERVAPREZZI_PLATFORM,
          fuels: {
            benzina_self: {
              entityId: 'sensor.s_ben',
              fuelKey: 'benzina_self',
              fuelName: 'Benzina',
              fuelSlug: 'benzina',
              serviceMode: 'self',
            },
          },
        },
      ]);

      expect(defaults).toEqual(['diesel', 'e10', 'e5', 'benzina_self']);
    });
  });

  describe('formatFuelLabel', () => {
    it('formats Osservaprezzi labels with localized service mode and falls back cleanly when offline', () => {
      const hassIt = makeHass({ language: 'it' });
      const hassEn = makeHass({ language: 'en' });

      expect(
        formatFuelLabel(
          'benzina_self',
          {
            entityId: 'sensor.x',
            fuelKey: 'benzina_self',
            fuelName: 'Benzina',
            fuelSlug: 'benzina',
            serviceMode: 'self',
          },
          hassIt,
          'card',
        ),
      ).toBe('Benzina Self');

      expect(formatFuelLabel('gpl_served', undefined, hassIt, 'editor')).toBe('GPL Servito');
      expect(formatFuelLabel('gpl_served', undefined, hassEn, 'editor')).toBe('GPL Served');
      expect(formatFuelLabel('hvolution_self', undefined, hassIt, 'card')).toBe('HVOlution Self');
    });
  });

  describe('parseOsservaprezziAddress', () => {
    it('parses standard MIMIT address with street, CAP, city and province code', () => {
      expect(parseOsservaprezziAddress('BORGHESANO LUCCHESE 2 - 00146 ROMA (RM)')).toEqual({
        street: 'Borghesano Lucchese 2',
        postcode: '00146',
        city: 'Roma (RM)',
      });
    });

    it('parses address with CAP without dash and uses municipality fallback', () => {
      expect(parseOsservaprezziAddress('BORGHESANO LUCCHESE 2 00146', 'ROMA', 'RM')).toEqual({
        street: 'Borghesano Lucchese 2',
        postcode: '00146',
        city: 'Roma (RM)',
      });
    });

    it('appends municipality only when not already included in raw address', () => {
      expect(parseOsservaprezziAddress('VIA ROMA 1', 'MILANO', 'MI')).toEqual({
        street: 'Via Roma 1',
        city: 'Milano (MI)',
      });
      expect(parseOsservaprezziAddress('VIA TORINO 5 MILANO', 'MILANO', 'MI')).toEqual({
        street: 'Via Torino 5 Milano',
        city: undefined,
      });
    });
  });

  describe('getOpeningStatusFromNextChange', () => {
    it('returns closing_soon within 60 minutes of closes_at and open earlier', () => {
      const now = new Date('2026-06-08T18:15:00');
      const closingSoon = makeEntity('sensor.next_change', '2026-06-08T19:00:00', { change_type: 'closes_at' });
      expect(getOpeningStatusFromNextChange(closingSoon, true, now)).toEqual({
        status: 'closing_soon',
        timeMinutes: 19 * 60,
        minutesLeft: 45,
      });

      const openLonger = makeEntity('sensor.next_change', '2026-06-08T21:30:00', { change_type: 'closes_at' });
      expect(getOpeningStatusFromNextChange(openLonger, true, now)).toEqual({
        status: 'open',
        timeMinutes: 21 * 60 + 30,
      });
    });

    it('maps opens_at to today, tomorrow, and weekday index', () => {
      const now = new Date('2026-06-08T06:00:00'); // Monday
      expect(
        getOpeningStatusFromNextChange(
          makeEntity('sensor.next_change', '2026-06-08T08:00:00', { change_type: 'opens_at' }),
          false,
          now,
        ),
      ).toEqual({
        status: 'opening_soon',
        timeMinutes: 8 * 60,
        dayLabel: 'today',
      });

      expect(
        getOpeningStatusFromNextChange(
          makeEntity('sensor.next_change', '2026-06-09T07:30:00', { change_type: 'opens_at' }),
          false,
          now,
        ),
      ).toEqual({
        status: 'opening_soon',
        timeMinutes: 7 * 60 + 30,
        dayLabel: 'tomorrow',
      });

      expect(
        getOpeningStatusFromNextChange(
          makeEntity('sensor.next_change', '2026-06-11T08:00:00', { change_type: 'opens_at' }),
          false,
          now,
        ),
      ).toEqual({
        status: 'opening_soon',
        timeMinutes: 8 * 60,
        dayLabel: '4', // Thursday
      });
    });
  });
});
