/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi, Mock } from 'vitest';
import '../src/tankerkoenig-card';
import * as utils from '../src/utils';
import { localize } from '../src/localize';
import {
  TankerkoenigCard as TankerkoenigCardClass,
  clearOpeningTimesCache,
  type TankerkoenigCard,
} from '../src/tankerkoenig-card';
import { HassEntity, HomeAssistant, TankerkoenigCardConfig } from '../src/types';

// Mock console.info
vi.spyOn(console, 'info').mockImplementation(() => undefined);

// Define a minimal interface for the ha-card element to satisfy TypeScript
interface HaCard extends HTMLElement {
  header?: string;
}

/**
 * Creates a mock station with entities and states.
 * @param id - A unique identifier for the station (e.g., 'aral').
 * @param name - The friendly name of the station.
 * @param brand - The brand of the station.
 * @param prices - An object with fuel prices.
 * @param status - The status of the station ('on' or 'off').
 * @returns An object containing entities and states for the mock station.
 */
const createMockStation = (
  id: string,
  name: string,
  brand: string,
  prices: { e5?: string; e10?: string; diesel?: string },
  status: 'on' | 'off' = 'on',
) => {
  const device_id = `device-${id}`;
  const states: HomeAssistant['states'] = {};
  const entities: HomeAssistant['entities'] = {};
  const devices: HomeAssistant['devices'] = {};

  const commonAttributes = {
    station_name: name,
    brand,
    street: 'Musterstraße',
    house_number: '1',
    postcode: 12345,
    city: 'Musterstadt',
  };

  devices[device_id] = {
    id: device_id,
    name: name,
  };

  for (const fuel of ['e5', 'e10', 'diesel'] as const) {
    if (prices[fuel]) {
      const entity_id = `sensor.${id}_${fuel}`;
      entities[entity_id] = { entity_id, device_id };
      states[entity_id] = {
        entity_id,
        state: prices[fuel] as string,
        attributes: {
          ...commonAttributes,
          friendly_name: `${name} ${fuel.toUpperCase()}`,
          fuel_type: fuel,
          unit_of_measurement: '€',
        },
        last_changed: new Date().toISOString(),
        last_updated: new Date().toISOString(),
      };
    }
  }

  const status_entity_id = `binary_sensor.${id}_status`;
  entities[status_entity_id] = { entity_id: status_entity_id, device_id };
  states[status_entity_id] = {
    entity_id: status_entity_id,
    state: status,
    attributes: { ...commonAttributes, friendly_name: `${name} Status` },
    last_changed: new Date().toISOString(),
    last_updated: new Date().toISOString(),
  };

  return { entities, states, devices, device_id };
};

describe('TankerkoenigCard', () => {
  let element: TankerkoenigCard;
  let hass: HomeAssistant;
  let config: TankerkoenigCardConfig;
  const fireEventSpy = vi.spyOn(utils, 'fireEvent');

  /**
   * Helper function to set up the card element with a given configuration and mock stations.
   * @param configUpdates - Partial configuration to apply.
   * @param stations - An array of mock station objects.
   */
  const setupCard = async (
    configUpdates: Partial<TankerkoenigCardConfig>,
    ...stations: ReturnType<typeof createMockStation>[]
  ) => {
    Object.assign(config, configUpdates);
    if (!configUpdates.stations) {
      config.stations = stations.map((s) => s.device_id);
    }
    hass.entities = stations.reduce((acc, s) => ({ ...acc, ...s.entities }), {});
    hass.states = stations.reduce((acc, s) => ({ ...acc, ...s.states }), {});
    hass.devices = stations.reduce((acc, s) => ({ ...acc, ...s.devices }), {});
    element.hass = hass;
    element.setConfig(config);
    await element.updateComplete;
  };

  beforeEach(() => {
    clearOpeningTimesCache();
    hass = {
      localize: (key: string) => key,
      language: 'en',
      locale: {
        language: 'en',
        number_format: 'comma_decimal',
        time_format: '24',
      },
      states: {},
      entities: {},
      devices: {},
      callWS: vi.fn(),
    } as HomeAssistant;

    config = {
      type: 'custom:tankerkoenig-card',
      stations: [],
    };

    element = document.createElement('tankerkoenig-card') as TankerkoenigCard;
    document.body.appendChild(element);
    utils.resetFailedLogoUrls();
    // The deprecation is announced once per page load, and a test suite is one page. Without
    // this, a test asserting the warning only passes while it is the first to use the key.
    utils.resetShowAddressWarning();
  });

  afterEach(() => {
    document.body.removeChild(element);
  });

  describe('Initialization and Configuration', () => {
    it('should create the component instance', () => {
      expect(element).toBeInstanceOf(HTMLElement);
      expect(element.tagName.toLowerCase()).toBe('tankerkoenig-card');
    });

    it('should throw an error if no stations are provided', () => {
      expect(() => element.setConfig({ type: 'custom:tankerkoenig-card', stations: [] })).toThrow(
        'You need to define at least one station entity',
      );
    });

    it('should still honour the superseded show_address key', async () => {
      // The key was declared "for backwards compatibility" and then read by nothing, so
      // `show_address: false` printed the address anyway.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({ show_address: false }, station);

      expect(element.shadowRoot?.querySelector('.address')).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('show_address'));
      warn.mockRestore();
    });

    it('should let an explicit address part win over the legacy key', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({ show_address: false, show_city: true }, station);

      expect(element.shadowRoot?.querySelector('.address')?.textContent?.trim()).toBe('Musterstadt');
      warn.mockRestore();
    });

    it('should announce the deprecation once per page, not once per card', async () => {
      // The latch lives in module state, so it outlives the card that tripped it. This test
      // sits after the other show_address tests on purpose: it is the arrangement in which a
      // suite that never resets the latch sees no warning at all.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });

      await setupCard({ show_address: false }, station);
      element.setConfig({ ...config, show_address: false });

      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  describe('Price font', () => {
    it('should declare the font once on the page, not inside the shadow root', async () => {
      // A second evaluation of the bundle (a duplicate resource) must not add it again.
      vi.resetModules();
      await import('../src/tankerkoenig-card');
      expect(document.head.querySelectorAll('style#tankerkoenig-card-font')).toHaveLength(1);
    });
  });

  describe('Card picker and layout', () => {
    it('should not throw when Home Assistant asks before hass exists', () => {
      expect(() => TankerkoenigCardClass.getStubConfig()).not.toThrow();
      expect(TankerkoenigCardClass.getStubConfig().stations).toEqual([]);
    });

    it('should only return keys that differ from the defaults', () => {
      // show_street, show_postcode and show_city are all on by default, so writing them into
      // every new card added three lines of YAML that say nothing.
      const stub = TankerkoenigCardClass.getStubConfig();
      expect(Object.keys(stub).sort()).toEqual(['stations', 'title']);
    });

    it('should pick the first tankerkoenig station it can find', () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      hass.entities = Object.fromEntries(
        Object.entries(station.entities).map(([id, entry]) => [id, { ...entry, platform: 'tankerkoenig' }]),
      );

      expect(TankerkoenigCardClass.getStubConfig(hass).stations).toEqual([station.device_id]);
    });

    it('should ignore entities of another integration', () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      hass.entities = Object.fromEntries(
        Object.entries(station.entities).map(([id, entry]) => [id, { ...entry, platform: 'demo' }]),
      );

      expect(TankerkoenigCardClass.getStubConfig(hass).stations).toEqual([]);
    });

    it('should not pick the device of a suggested entity from another integration', () => {
      // The picker passes its own entity list, whatever the platform. The first one with a
      // device used to win, so the preview read "Station not found" for the Backup device.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      hass.entities = {
        'sensor.backup_backup_manager_state': {
          entity_id: 'sensor.backup_backup_manager_state',
          platform: 'backup',
          device_id: 'device-backup',
        },
        ...Object.fromEntries(
          Object.entries(station.entities).map(([id, entry]) => [id, { ...entry, platform: 'tankerkoenig' }]),
        ),
      };

      expect(TankerkoenigCardClass.getStubConfig(hass, ['sensor.backup_backup_manager_state']).stations).toEqual([
        station.device_id,
      ]);
      expect(TankerkoenigCardClass.getStubConfig(hass, ['sensor.backup_backup_manager_state']).stations).toEqual(
        TankerkoenigCardClass.getStubConfig(hass, []).stations,
      );
    });

    it('should pick the station of a suggested tankerkoenig entity first', () => {
      const aral = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      const shell = createMockStation('shell', 'Shell', 'Shell', { e5: '1.799' });
      hass.entities = {
        'sensor.backup_backup_manager_state': {
          entity_id: 'sensor.backup_backup_manager_state',
          platform: 'backup',
          device_id: 'device-backup',
        },
        ...Object.fromEntries(
          Object.entries({ ...aral.entities, ...shell.entities }).map(([id, entry]) => [
            id,
            { ...entry, platform: 'tankerkoenig' },
          ]),
        ),
      };

      // Without a suggestion the registry order decides, so aral comes first ...
      expect(TankerkoenigCardClass.getStubConfig(hass, []).stations).toEqual([aral.device_id]);
      // ... and a suggested shell entity beats it, even behind an entity of another integration.
      expect(
        TankerkoenigCardClass.getStubConfig(hass, ['sensor.backup_backup_manager_state', 'binary_sensor.shell_status'])
          .stations,
      ).toEqual([shell.device_id]);
    });

    describe('getEntitySuggestion', () => {
      const suggest = (entityId: string) =>
        window.customCards?.find((card) => card.type === 'tankerkoenig-card')?.getEntitySuggestion?.(hass, entityId);

      const withPlatform = (station: ReturnType<typeof createMockStation>, platform: string) => {
        hass.entities = Object.fromEntries(
          Object.entries(station.entities).map(([id, entry]) => [id, { ...entry, platform }]),
        );
        hass.states = station.states;
        hass.devices = station.devices;
      };

      it('should suggest the station a tankerkoenig entity belongs to', () => {
        const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
        withPlatform(station, 'tankerkoenig');

        expect(suggest('sensor.aral_e5')?.config).toEqual({
          type: 'custom:tankerkoenig-card',
          title: 'Tankerkönig',
          stations: [station.device_id],
        });
        // The status entity belongs to the same station, so it suggests the same card.
        expect(suggest('binary_sensor.aral_status')?.config.stations).toEqual([station.device_id]);
      });

      it('should suggest exactly the card the picker would otherwise create', () => {
        const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
        withPlatform(station, 'tankerkoenig');

        const { type, ...rest } = suggest('sensor.aral_e5')?.config ?? {};
        expect(type).toBe('custom:tankerkoenig-card');
        expect(rest).toEqual(TankerkoenigCardClass.getStubConfig(hass, ['sensor.aral_e5']));
      });

      it('should suggest a config the card accepts', () => {
        const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
        withPlatform(station, 'tankerkoenig');

        const config = suggest('sensor.aral_e5')?.config as TankerkoenigCardConfig;
        expect(() => element.setConfig(config)).not.toThrow();
      });

      it('should not suggest the card for another integration', () => {
        const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
        withPlatform(station, 'demo');

        expect(suggest('sensor.aral_e5')).toBeNull();
      });

      it('should not suggest the card for a tankerkoenig entity without a station', () => {
        // The card is configured by device; an entity without one gives it nothing to show,
        // and getStubConfig would quietly fall back to some other station.
        const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
        withPlatform(station, 'tankerkoenig');
        hass.entities['sensor.orphan'] = { entity_id: 'sensor.orphan', platform: 'tankerkoenig' };

        expect(suggest('sensor.orphan')).toBeNull();
      });

      it('should not suggest the card for an entity missing from the registry', () => {
        expect(suggest('sensor.unknown')).toBeNull();
      });
    });

    it('should report a card size that follows the station count', async () => {
      // A constant 3 made a one-station card tower over its content and clipped a long one
      // in a masonry column.
      const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
      const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });
      const station3 = createMockStation('station3', 'Station 3', 'Brand3', { e10: '1.60' });

      await setupCard({}, station1);
      expect(element.getCardSize()).toBe(2);

      await setupCard({}, station1, station2, station3);
      expect(element.getCardSize()).toBe(4);
    });

    it('should let the sections grid measure it', async () => {
      // A row per station plus one for the header was already on its second
      // attempt, and a station row is not one grid row anyway - whether it
      // wraps depends on a column width this code cannot see.
      const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
      const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });
      await setupCard({}, station1, station2);

      expect(element.getGridOptions()).toEqual({
        columns: 'full',
        min_columns: 4,
        rows: 'auto',
        min_rows: 2,
      });
    });

    it('should count the rows it renders, not the stations it was given', async () => {
      // show_only_cheapest renders one row out of three, so counting stations.length put the
      // card back to towering over its content - the symptom the row count was meant to cure.
      const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
      const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });
      const station3 = createMockStation('station3', 'Station 3', 'Brand3', { e10: '1.60' });

      await setupCard(
        { sort_by: 'e10', show_only_cheapest: true, show_only_cheapest_count: 1 },
        station1,
        station2,
        station3,
      );

      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
      expect(element.getCardSize()).toBe(2);
    });

    it('should not count a station that hide_unavailable_stations drops', async () => {
      const open = createMockStation('open', 'Open', 'Brand1', { e10: '1.80' });
      const closed = createMockStation('closed', 'Closed', 'Brand2', { e10: '1.70' }, 'off');

      await setupCard({ hide_unavailable_stations: true }, open, closed);

      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
      expect(element.getCardSize()).toBe(2);
    });

    it('should fall back to the configured count before Home Assistant hands it a hass', () => {
      // The sizing hooks can be asked before the card has any state to filter with.
      // Only masonry still needs a number; the sections grid measures instead.
      element.setConfig({ ...config, stations: ['device-1', 'device-2', 'device-3'] });

      expect(element.getCardSize()).toBe(4);
      expect(element.getGridOptions().rows).toBe('auto');
    });
  });

  describe('Rendering', () => {
    it('should render a title if provided', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({ title: 'Fuel Prices' }, station);

      const card = element.shadowRoot?.querySelector<HaCard>('ha-card');
      expect(card?.header).toBe('Fuel Prices');
    });

    it('should render station details correctly', async () => {
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', {
        e5: '1.899',
        e10: '1.799',
        diesel: '1.699',
      });
      await setupCard({}, station);

      const stationEl = element.shadowRoot?.querySelector('.station');
      expect(stationEl).not.toBeNull();

      expect(stationEl?.classList.contains('open')).toBe(true);
      expect(stationEl?.querySelector('.station-name')?.textContent).toBe('ARAL Tankstelle');

      const prices = stationEl?.querySelectorAll('.price-container');
      const fuelTypes = stationEl?.querySelectorAll('.fuel-type');
      const priceValues = stationEl?.querySelectorAll('.price');

      expect(prices?.length).toBe(3);
      expect(fuelTypes?.[0].textContent).toBe('Diesel');
      expect(priceValues?.[0].textContent).toContain('1.69');
      expect(fuelTypes?.[1].textContent).toBe('E10');
      expect(priceValues?.[1].textContent).toContain('1.79');
    });
  });

  describe('Station name', () => {
    // A station known neither by its device nor by a station_name attribute is named after
    // one of its entities - the only place the card fell back to friendly_name.
    const namelessStation = () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.devices = {};
      for (const stateObj of Object.values(station.states)) delete stateObj.attributes.station_name;
      return station;
    };

    it("should compose the name with Home Assistant's formatter", async () => {
      const formatEntityName = vi.fn(() => 'Formatted name');
      hass.formatEntityName = formatEntityName;
      await setupCard({}, namelessStation());

      expect(element.shadowRoot?.querySelector('.station-name')?.textContent).toBe('Formatted name');
      expect(formatEntityName).toHaveBeenCalledWith(expect.objectContaining({ entity_id: 'sensor.aral_e5' }), [
        { type: 'device' },
        { type: 'entity' },
      ]);
    });

    it('should fall back to friendly_name without the formatter', async () => {
      // Home Assistant before 2026.4 has no formatEntityName.
      await setupCard({}, namelessStation());

      expect(element.shadowRoot?.querySelector('.station-name')?.textContent).toBe('ARAL E5');
    });

    it('should fall back to friendly_name when the formatter returns nothing', async () => {
      hass.formatEntityName = () => '';
      await setupCard({}, namelessStation());

      expect(element.shadowRoot?.querySelector('.station-name')?.textContent).toBe('ARAL E5');
    });

    it('should not ask the formatter while the device names the station', async () => {
      const formatEntityName = vi.fn(() => 'Formatted name');
      hass.formatEntityName = formatEntityName;
      await setupCard({}, createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' }));

      expect(element.shadowRoot?.querySelector('.station-name')?.textContent).toBe('ARAL Tankstelle');
      expect(formatEntityName).not.toHaveBeenCalled();
    });
  });

  describe('Display Options', () => {
    it('should show full address by default', async () => {
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      const addressEl = element.shadowRoot?.querySelector('.address');
      expect(addressEl).not.toBeNull();
      expect(addressEl?.textContent).toBe('Musterstraße 1, 12345 Musterstadt');
    });

    it('should hide parts of the address when configured', async () => {
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' });
      await setupCard({ show_street: false, show_postcode: true, show_city: true }, station);
      const addressEl = element.shadowRoot?.querySelector('.address');
      expect(addressEl?.textContent).toBe('12345 Musterstadt');
    });

    it('should hide address completely when all parts are false', async () => {
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' });
      await setupCard({ show_street: false, show_postcode: false, show_city: false }, station);
      const addressEl = element.shadowRoot?.querySelector('.address');
      expect(addressEl).toBeNull();
    });

    it('should display postcode with 5 digits even if it has a leading zero', async () => {
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' });
      // Inject a postcode with a leading zero (represented as 7743 in the mock data)
      station.states['sensor.aral_e5'].attributes.postcode = 7743;
      await setupCard({}, station);

      const addressEl = element.shadowRoot?.querySelector('.address');
      expect(addressEl).not.toBeNull();
      expect(addressEl?.textContent).toBe('Musterstraße 1, 07743 Musterstadt');
    });

    it('should show last updated when show_last_updated is true', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({ show_last_updated: true }, station);

      const lastUpdatedEl = element.shadowRoot?.querySelector('.last-updated');
      expect(lastUpdatedEl).not.toBeNull();
    });

    it('should apply custom colors for price background and font', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard(
        { price_bg_color: 'rgb(255, 0, 0)', price_font_color: 'rgb(0, 0, 255)' }, // red bg, blue font
        station,
      );

      const priceContainer = element.shadowRoot?.querySelector<HTMLElement>('.price-container');
      expect(priceContainer).not.toBeNull();

      expect(priceContainer?.style.getPropertyValue('--local-price-bg-color')).toBe('rgb(255, 0, 0)');
      expect(priceContainer?.style.getPropertyValue('--local-price-font-color')).toBe('rgb(0, 0, 255)');
    });

    it('should apply custom RGBA colors for price background', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({ price_bg_color: 'rgba(255, 0, 0, 0.5)' }, station); // red with 50% transparency

      const priceContainer = element.shadowRoot?.querySelector<HTMLElement>('.price-container');
      expect(priceContainer).not.toBeNull();

      expect(priceContainer?.style.getPropertyValue('--local-price-bg-color')).toBe('rgba(255, 0, 0, 0.5)');
    });
  });

  describe('Sorting and Filtering', () => {
    it('should sort fuel types based on configuration', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899', e10: '1.799', diesel: '1.699' });
      await setupCard({ fuel_types: ['diesel', 'e10', 'e5'] }, station);

      const prices = element.shadowRoot?.querySelectorAll('.fuel-type');
      expect(prices?.[0].textContent).toBe('Diesel');
      expect(prices?.[1].textContent).toBe('E10');
      expect(prices?.[2].textContent).toBe('E5');
    });

    it('should hide unavailable stations when configured', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'off');
      await setupCard({ hide_unavailable_stations: true }, station);

      const stations = element.shadowRoot?.querySelectorAll('.station');
      expect(stations?.length).toBe(0);
    });

    it('should sort stations by price when sort_by is configured', async () => {
      const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
      const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });

      await setupCard({ sort_by: 'e10' }, station1, station2);

      const stationNames = element.shadowRoot?.querySelectorAll('.station-name');
      expect(stationNames?.[0].textContent).toBe('Station 2');
      expect(stationNames?.[1].textContent).toBe('Station 1');
    });

    describe('show_only_cheapest', () => {
      it('should show only the cheapest station when show_only_cheapest is true', async () => {
        const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
        const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });

        await setupCard({ sort_by: 'e10', show_only_cheapest: true }, station1, station2);

        const stationEls = element.shadowRoot?.querySelectorAll('.station');
        expect(stationEls?.length).toBe(1);
        const stationName = stationEls?.[0].querySelector('.station-name');
        expect(stationName?.textContent).toBe('Station 2');
      });

      it('should break a price tie by the configured station order', async () => {
        const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
        const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });
        const station3 = createMockStation('station3', 'Station 3', 'Brand3', { e10: '1.70' });

        await setupCard({ sort_by: 'e10', show_only_cheapest: true }, station1, station3, station2);

        const stationEls = element.shadowRoot?.querySelectorAll('.station');
        expect(stationEls?.length).toBe(1);
        expect(stationEls?.[0].querySelector('.station-name')?.textContent).toBe('Station 3');
      });

      it('should not filter stations if show_only_cheapest is true but sort_by is none', async () => {
        const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
        const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });

        await setupCard({ sort_by: 'none', show_only_cheapest: true }, station1, station2);

        expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(2);
      });

      it('should show the requested number of cheapest stations', async () => {
        const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.90' });
        const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.80' });
        const station3 = createMockStation('station3', 'Station 3', 'Brand3', { e10: '1.70' });
        const station4 = createMockStation('station4', 'Station 4', 'Brand4', { e10: '1.60' });

        await setupCard(
          { sort_by: 'e10', show_only_cheapest: true, show_only_cheapest_count: 2 },
          station1,
          station2,
          station3,
          station4,
        );

        const stationEls = element.shadowRoot?.querySelectorAll('.station');
        expect(stationEls?.length).toBe(2);
        expect(stationEls?.[0].querySelector('.station-name')?.textContent).toBe('Station 4');
        expect(stationEls?.[1].querySelector('.station-name')?.textContent).toBe('Station 3');
      });
    });
  });

  describe('Price Indicators and Data States', () => {
    it('should show price up indicator when price has risen', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.829' });
      await setupCard({ show_price_changes: true }, station);

      (hass.callWS as Mock).mockResolvedValue({
        'sensor.aral_e5': [
          { s: '1.809', lu: Date.now() - 1000 },
          { s: '1.829', lu: Date.now() },
        ],
      });
      await element['_fetchPriceChanges'](); // Manually trigger as it's called on firstUpdated
      await element.updateComplete;

      const indicator = element.shadowRoot?.querySelector('.price-change-indicator');
      expect(indicator?.classList.contains('price-up')).toBe(true);
    });

    it('should load the price history when the hass only arrives after the config', async () => {
      // The first update then ran without a hass, so the history was never asked for.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.829' });
      element.setConfig({ ...config, stations: [station.device_id], show_price_changes: true });
      await element.updateComplete;

      (hass.callWS as Mock).mockResolvedValue({
        'sensor.aral_e5': [
          { s: '1.809', lu: Date.now() - 1000 },
          { s: '1.829', lu: Date.now() },
        ],
      });
      Object.assign(hass, { entities: station.entities, states: station.states, devices: station.devices });
      element.hass = hass;
      await element.updateComplete;
      await new Promise((resolve) => setTimeout(resolve, 0));
      await element.updateComplete;

      const indicator = element.shadowRoot?.querySelector('.price-change-indicator');
      expect(indicator?.classList.contains('price-up')).toBe(true);
    });

    it('should show price down indicator when price has fallen', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.809' });
      await setupCard({ show_price_changes: true }, station);

      (hass.callWS as Mock).mockResolvedValue({
        'sensor.aral_e5': [
          { s: '1.829', lu: Date.now() - 1000 },
          { s: '1.809', lu: Date.now() },
        ],
      });
      await element['_fetchPriceChanges'](); // Manually trigger
      await element.updateComplete;

      const indicator = element.shadowRoot?.querySelector('.price-change-indicator');
      expect(indicator?.classList.contains('price-down')).toBe(true);
    });

    it('should display placeholder for unavailable price', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899', e10: 'unavailable' });
      await setupCard({ fuel_types: ['e10', 'e5'] }, station);

      const priceValues = element.shadowRoot?.querySelectorAll('.price');
      // e10 is unavailable
      expect(priceValues?.[0].textContent).toContain('-.--');
      // e5 is available
      expect(priceValues?.[1].textContent).toContain('1.89');
    });
  });

  describe('Price formatting', () => {
    it('should not throw and should still render a price state without a decimal point', async () => {
      // The card used to split the state on '.' and index the second half unconditionally,
      // so an integer state took the whole render down with a TypeError.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '2' });
      await setupCard({}, station);

      const priceEl = element.shadowRoot?.querySelector('.price');
      expect(priceEl).not.toBeNull();
      expect(priceEl?.textContent).toContain('2.00');
      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
    });

    it('should render the price with the decimal separator the locale asks for', async () => {
      hass.language = 'de';
      hass.locale = { language: 'de', number_format: 'decimal_comma', time_format: '24' };
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      const priceEl = element.shadowRoot?.querySelector('.price');
      expect(priceEl?.textContent).toContain('1,89');
      expect(priceEl?.querySelector('sup')?.textContent).toBe('9');
    });

    it('should render the placeholder of an unavailable price with the locale separator', async () => {
      hass.language = 'de';
      hass.locale = { language: 'de', number_format: 'decimal_comma', time_format: '24' };
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: 'unavailable' });
      await setupCard({ fuel_types: ['e5'] }, station);

      const priceEl = element.shadowRoot?.querySelector('.price');
      expect(priceEl?.textContent).toContain('-,--');
      expect(priceEl?.querySelector('sup')?.textContent).toBe('-');
    });
  });

  describe('Renamed status entities', () => {
    const renameStatus = (station: ReturnType<typeof createMockStation>, deviceClass = 'opening') => {
      const oldId = 'binary_sensor.demo_status';
      const entityId = 'binary_sensor.demo_open';
      station.entities[entityId] = { ...station.entities[oldId], entity_id: entityId };
      station.states[entityId] = {
        ...station.states[oldId],
        entity_id: entityId,
        attributes: { ...station.states[oldId].attributes, device_class: deviceClass },
      };
      delete station.entities[oldId];
      delete station.states[oldId];
      return entityId;
    };

    it.each([
      ['on', 'Open'],
      ['off', 'Closed'],
      ['unavailable', 'Status unknown'],
    ])('should render a renamed opening sensor in state %s', async (state, label) => {
      const station = createMockStation('demo', 'Demo station', 'Demo', { e5: '1.899' });
      const entityId = renameStatus(station);
      station.states[entityId].state = state;
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe(label);
    });

    // Home Assistant 2026.6 and 2026.7 still gave the sensor the `door` device class.
    it('should render a renamed sensor with the door device class of older Home Assistant', async () => {
      const station = createMockStation('demo', 'Demo station', 'Demo', { e5: '1.899' }, 'off');
      renameStatus(station, 'door');
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Closed');
    });

    it('should hide a closed station whose opening sensor was renamed', async () => {
      const station = createMockStation('demo', 'Demo station', 'Demo', { e5: '1.899' }, 'off');
      renameStatus(station);
      await setupCard({ hide_unavailable_stations: true }, station);

      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(0);
    });

    it('should ignore other sensor types when resolving the opening status', async () => {
      const station = createMockStation('demo', 'Demo station', 'Demo', { e5: '1.899' });
      const entityId = 'binary_sensor.demo_status';
      station.states[entityId].attributes.device_class = 'opening';
      for (const [otherId, deviceClass] of [
        ['binary_sensor.demo_motion', 'motion'],
        ['sensor.demo_other', 'opening'],
      ]) {
        station.entities[otherId] = { entity_id: otherId, device_id: station.device_id };
        station.states[otherId] = {
          ...station.states[entityId],
          entity_id: otherId,
          state: 'off',
          attributes: { device_class: deviceClass },
        };
      }
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Open');
    });

    it('should follow the opening sensor after an entity registry rename', async () => {
      const station = createMockStation('demo', 'Demo station', 'Demo', { e5: '1.899' });
      await setupCard({}, station);
      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Open');

      const entityId = renameStatus(station);
      element.hass = { ...hass, entities: { ...station.entities }, states: { ...station.states } };
      await element.updateComplete;
      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Open');

      element.hass = {
        ...element.hass,
        states: { ...element.hass.states, [entityId]: { ...station.states[entityId], state: 'off' } },
      };
      await element.updateComplete;
      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Closed');
    });
  });

  describe('Unresolvable entities', () => {
    it('should report an unknown status instead of claiming the station is closed', async () => {
      // No status entity at all: the card was told nothing, and used to render a greyed-out
      // "Closed" badge - a statement it had no basis for.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      delete station.states['binary_sensor.aral_status'];
      delete station.entities['binary_sensor.aral_status'];
      await setupCard({}, station);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge?.textContent).toBe('Status unknown');
      expect(badge?.classList.contains('badge-closed')).toBe(false);

      const stationEl = element.shadowRoot?.querySelector('.station');
      expect(stationEl?.classList.contains('closed')).toBe(false);
      expect(stationEl?.classList.contains('unknown')).toBe(true);
    });

    it('should report an unknown status when the status entity is unavailable', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states['binary_sensor.aral_status'].state = 'unavailable';
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Status unknown');
      expect(element.shadowRoot?.querySelector('.station')?.classList.contains('closed')).toBe(false);
    });

    it('should keep a station of unknown status when unavailable stations are hidden', async () => {
      // Hiding it would drop a configured station on the strength of a guess.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states['binary_sensor.aral_status'].state = 'unavailable';
      await setupCard({ hide_unavailable_stations: true }, station);

      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
    });

    it('should not print the word undefined when a station reports no postcode', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      delete station.states['sensor.aral_e5'].attributes.postcode;
      await setupCard({}, station);

      const addressEl = element.shadowRoot?.querySelector('.address');
      expect(addressEl?.textContent).not.toContain('undefined');
      expect(addressEl?.textContent).toBe('Musterstraße 1, Musterstadt');
    });

    it('should warn instead of rendering a placeholder for a price entity that is gone', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899', e10: '1.799' });
      await setupCard({ fuel_types: ['e5', 'e10'] }, station);

      // The entity disappears after the cache was built, e.g. the integration was reloaded.
      const states = { ...hass.states };
      delete states['sensor.aral_e10'];
      element.hass = { ...hass, states };
      await element.updateComplete;

      const warning = element.shadowRoot?.querySelector('.price-warning');
      expect(warning?.textContent?.trim()).toBe('Entity not found: sensor.aral_e10');
    });

    it('should still sort when a station lost the entity it is sorted by', async () => {
      const station1 = createMockStation('station1', 'Station 1', 'Brand1', { e10: '1.80' });
      const station2 = createMockStation('station2', 'Station 2', 'Brand2', { e10: '1.70' });
      await setupCard({ sort_by: 'e10' }, station1, station2);

      const states = { ...hass.states };
      delete states['sensor.station2_e10'];
      element.hass = { ...hass, states };
      await element.updateComplete;

      // Reading the state directly threw a TypeError here and took the card down.
      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(2);
    });
  });

  describe('Entities appearing and price history', () => {
    it('should pick up an entity that only gets a state after the first render', async () => {
      // The registry lists the sensor from the start, but it has no state yet - an
      // integration still starting up. The cache skipped it and nothing ever looked again,
      // so the price stayed missing until the page was reloaded.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899', diesel: '1.699' });
      const lateState = station.states['sensor.aral_diesel'];
      delete station.states['sensor.aral_diesel'];
      (hass.callWS as Mock).mockResolvedValue({});
      await setupCard({ fuel_types: ['e5', 'diesel'], show_price_changes: true }, station);
      (hass.callWS as Mock).mockClear();

      expect(element.shadowRoot?.querySelectorAll('.price-container').length).toBe(1);

      element.hass = { ...hass, states: { ...hass.states, 'sensor.aral_diesel': lateState } };
      await element.updateComplete;

      const containers = element.shadowRoot?.querySelectorAll('.price-container');
      expect(containers?.length).toBe(2);
      expect(element.shadowRoot?.querySelector('.price-container.diesel')).not.toBeNull();
      // A new price sensor of this card still needs its history.
      expect(hass.callWS as Mock).toHaveBeenCalledTimes(1);
    });

    it('should not refetch the history when an unrelated registry entry changes', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.809' });
      (hass.callWS as Mock).mockResolvedValue({});
      await setupCard({ show_price_changes: true }, station);
      (hass.callWS as Mock).mockClear();

      // Home Assistant replaces hass.entities on any registry change in the whole install.
      element.hass = { ...hass, entities: { ...hass.entities, 'light.unrelated': { entity_id: 'light.unrelated' } } };
      await element.updateComplete;

      expect(hass.callWS as Mock).not.toHaveBeenCalled();
    });

    it('should derive a price direction from the observed change without asking for history', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.809' });
      (hass.callWS as Mock).mockResolvedValue({});
      await setupCard({ show_price_changes: true }, station);
      (hass.callWS as Mock).mockClear();

      const raised = { ...hass.states['sensor.aral_e5'], state: '1.829' };
      element.hass = { ...hass, states: { ...hass.states, 'sensor.aral_e5': raised } };
      await element.updateComplete;

      expect(element.shadowRoot?.querySelector('.price-change-indicator')?.classList.contains('price-up')).toBe(true);
      // The card already held both states; refetching 24 hours of history for all entities
      // on every observed change was pure waste.
      expect(hass.callWS as Mock).not.toHaveBeenCalled();
    });

    it('should survive a history call that rejects', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      (hass.callWS as Mock).mockRejectedValue(new Error('recorder is not set up'));

      await setupCard({ show_price_changes: true }, station);
      await expect(element['_fetchPriceChanges']()).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalled();
      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
      warn.mockRestore();
    });
  });

  describe('Interactions', () => {
    it('should fire hass-more-info event on click', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { diesel: '1.899' });
      await setupCard({}, station);

      const priceEl = element.shadowRoot?.querySelector<HTMLElement>('.price-container');
      priceEl?.click();

      expect(fireEventSpy).toHaveBeenCalledWith(element, 'hass-more-info', { entityId: 'sensor.aral_diesel' });
    });
  });

  describe('Accessibility and motion', () => {
    it('should name the station group without making it a tab stop', async () => {
      // Enter does nothing on the row itself, so a tab stop per station was twenty dead
      // stops on a twenty-station card. The accessible name stays.
      const station = createMockStation('aral', 'ARAL Tankstelle', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      const stationEl = element.shadowRoot?.querySelector('.station');
      expect(stationEl?.hasAttribute('tabindex')).toBe(false);
      expect(stationEl?.getAttribute('role')).toBe('group');
      expect(stationEl?.getAttribute('aria-label')).toBe('ARAL Tankstelle');
    });

    it('should not make the card itself a tab stop', async () => {
      // ha-card has no behaviour of its own; a focus stop that does nothing is noise for
      // anyone moving through the dashboard by keyboard.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('ha-card')?.hasAttribute('tabindex')).toBe(false);
    });

    it('should only expose the badge as a button when it opens the opening hours', async () => {
      const plain = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, plain);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge?.hasAttribute('role')).toBe(false);
      expect(badge?.hasAttribute('tabindex')).toBe(false);
    });

    it('should report the callout state on the badge button', async () => {
      const station = createMockStation('shell', 'Shell', 'Shell', { e5: '1.899' });
      station.states['binary_sensor.shell_status'].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({}, station);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge?.getAttribute('role')).toBe('button');
      expect(badge?.getAttribute('aria-expanded')).toBe('false');

      badge?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;
      expect(element.shadowRoot?.querySelector('.badge')?.getAttribute('aria-expanded')).toBe('true');
    });

    it('should only mark a station name for the marquee when it overflows', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      // jsdom reports zero for both, so the widths are stubbed the way a browser reports
      // them: the marquee must stay off a name that fits.
      const name = element.shadowRoot?.querySelector<HTMLElement>('.station-name') as HTMLElement;
      const stub = (scrollWidth: number, clientWidth: number) => {
        Object.defineProperty(name, 'scrollWidth', { value: scrollWidth, configurable: true });
        Object.defineProperty(name, 'clientWidth', { value: clientWidth, configurable: true });
      };

      stub(100, 200);
      element['_markOverflowingNames']();
      expect(name.classList.contains('can-marquee')).toBe(false);

      stub(400, 200);
      element['_markOverflowingNames']();
      expect(name.classList.contains('can-marquee')).toBe(true);
    });
  });

  describe('Custom Logo', () => {
    it('should use the default logo if no custom logo is provided', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      const logo = element.shadowRoot?.querySelector<HTMLImageElement>('.logo');
      expect(logo?.src).toContain('aral.png');
    });

    it('should use the custom logo when provided in the configuration', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      const customLogoUrl = 'https://example.com/my-custom-logo.png';
      await setupCard({ stations: [{ device: station.device_id, logo: customLogoUrl }] }, station);

      const logo = element.shadowRoot?.querySelector<HTMLImageElement>('.logo');
      expect(logo?.src).toBe(customLogoUrl);
    });

    it('should fall back to the inline placeholder when the logo fails to load', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      await setupCard({}, station);

      const logo = element.shadowRoot?.querySelector<HTMLImageElement>('.logo') as HTMLImageElement;
      logo.dispatchEvent(new Event('error'));

      // A remote fallback would fail as well on an unreachable host and loop forever.
      expect(logo.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
      expect(logo.getAttribute('src')?.startsWith('data:image/svg+xml,')).toBe(true);
    });

    it('should keep the placeholder when a later render writes the logo again', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      const brokenLogo = 'https://example.com/broken.png';
      const otherLogo = 'https://example.com/other.png';
      await setupCard({ stations: [{ device: station.device_id, logo: brokenLogo }] }, station);

      const logo = element.shadowRoot?.querySelector<HTMLImageElement>('.logo') as HTMLImageElement;
      logo.dispatchEvent(new Event('error'));
      expect(logo.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);

      // The station list is unkeyed, so Lit reuses this <img> across renders: it commits
      // another station's URL into the same slot and later the broken one again. Neither
      // write may resurrect the broken URL over the placeholder.
      element.setConfig({
        type: 'custom:tankerkoenig-card',
        stations: [{ device: station.device_id, logo: otherLogo }],
      });
      await element.updateComplete;
      element.setConfig({
        type: 'custom:tankerkoenig-card',
        stations: [{ device: station.device_id, logo: brokenLogo }],
      });
      await element.updateComplete;

      const logoAfterRerender = element.shadowRoot?.querySelector<HTMLImageElement>('.logo');
      expect(logoAfterRerender?.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
    });
  });

  describe('Prices side by side on a narrow card', () => {
    // Not restoreAllMocks: that would undo the suite-wide fireEvent spy.
    let fitSpy: ReturnType<typeof vi.spyOn> | undefined;
    afterEach(() => {
      fitSpy?.mockRestore();
      fitSpy = undefined;
    });

    it('should stack the prices where side by side does not fit', async () => {
      fitSpy = vi.spyOn(utils, 'fitPrices').mockReturnValue('stacked');
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899', e10: '1.839', diesel: '1.699' });
      await setupCard({ show_prices_side_by_side: true }, station);
      await element.updateComplete;

      const prices = element.shadowRoot?.querySelector('.prices') as HTMLElement;
      expect(prices.classList.contains('prices-side-by-side')).toBe(false);
    });

    it('should shrink the prices where a little is enough', async () => {
      fitSpy = vi.spyOn(utils, 'fitPrices').mockReturnValue(0.93);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e10: '1.839', diesel: '1.699' });
      await setupCard({ show_prices_side_by_side: true }, station);
      await element.updateComplete;

      const prices = element.shadowRoot?.querySelector('.prices') as HTMLElement;
      expect(prices.classList.contains('prices-side-by-side')).toBe(true);
      expect(prices.style.getPropertyValue('--prices-zoom')).toBe('0.93');
    });

    it('should watch the ha-card for size changes, not the inline host', async () => {
      const observe = vi.spyOn(ResizeObserver.prototype, 'observe');
      const station = createMockStation('aral', 'ARAL', 'ARAL', { diesel: '1.699' });
      await setupCard({ show_prices_side_by_side: true }, station);

      expect(observe.mock.calls.map(([target]) => target.tagName)).toEqual(['HA-CARD']);
      observe.mockRestore();
    });

    it('should not measure a card that does not ask for side by side', async () => {
      fitSpy = vi.spyOn(utils, 'fitPrices');
      const station = createMockStation('aral', 'ARAL', 'ARAL', { diesel: '1.699' });
      await setupCard({}, station);

      expect(fitSpy).not.toHaveBeenCalled();
      expect(element.shadowRoot?.querySelector('.prices')?.classList.contains('prices-side-by-side')).toBe(false);
    });
  });

  describe('Opening times from the action', () => {
    const openingTimesCalls = () =>
      (hass.callWS as Mock).mock.calls.filter(([message]) => message.type === 'call_service');

    const answerWith = (response: Record<string, unknown>) =>
      (hass.callWS as Mock).mockImplementation(async (message: { type: string }) =>
        message.type === 'call_service' ? { context: {}, response } : {},
      );

    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await element.updateComplete;
    };

    beforeEach(() => {
      hass.services = { tankerkoenig: { get_opening_times: {} } };
    });

    it('should take public holidays from the Holiday integration calendar', async () => {
      // Friday 25 December 06:00, a holiday: the station opens on Saturday, not at 07:00 today.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-25T06:00:00'));
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'off');
      station.states['binary_sensor.aral_status'].attributes.opening_times = [
        { days: 'Täglich ausser Sonn- und Feiertagen', start_time: '07:00:00', end_time: '21:00:00' },
      ];
      Object.assign(station.entities, {
        'calendar.deutschland_nw': { entity_id: 'calendar.deutschland_nw', platform: 'holiday' },
      });
      (hass.callWS as Mock).mockImplementation(async (message: { type: string; domain?: string }) =>
        message.domain === 'calendar'
          ? { response: { 'calendar.deutschland_nw': { events: [{ start: '2026-12-25', end: '2026-12-26' }] } } }
          : {},
      );
      hass.services = {};

      try {
        await setupCard({}, station);
        await settle();

        expect(openingTimesCalls()[0][0]).toMatchObject({
          domain: 'calendar',
          service: 'get_events',
          target: { entity_id: 'calendar.deutschland_nw' },
        });
        expect(element.shadowRoot?.querySelector('.badge')?.textContent).toBe('Opens tomorrow at 07:00');
      } finally {
        vi.useRealTimers();
      }
    });

    it('should show the opening times the action returns', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      answerWith({
        'binary_sensor.aral_status': {
          opening_times: [
            { days: 'Mo-Fr', start_time: '08:30:00', end_time: '19:00:00' },
            { days: 'Samstag', start_time: '08:30:00', end_time: '18:00:00' },
          ],
        },
      });
      await setupCard({}, station);
      await settle();

      expect(openingTimesCalls()).toEqual([
        [
          {
            type: 'call_service',
            domain: 'tankerkoenig',
            service: 'get_opening_times',
            target: { entity_id: ['binary_sensor.aral_status'] },
            return_response: true,
          },
        ],
      ]);

      element.shadowRoot
        ?.querySelector('.badge')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      const lines = element.shadowRoot?.querySelectorAll('.opening-hours-callout .opening-hours-line');
      expect(lines?.length).toBe(2);
      expect(lines?.[0].querySelector('.opening-hours-days')?.textContent).toBe('Mon-Fri');
      expect(lines?.[0].querySelector('.opening-hours-time')?.textContent).toBe('08:30-19:00');
    });

    it('should show the 24/7 badge for a station the action reports open around the clock', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      answerWith({
        'binary_sensor.aral_status': {
          opening_times: [{ days: 'Mo-So', start_time: '00:00:00', end_time: '23:59:59' }],
        },
      });
      await setupCard({}, station);
      await settle();

      expect(element.shadowRoot?.querySelector('.badge-247')?.textContent).toBe('24/7');
    });

    it('should not ask again on a price update', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      answerWith({ 'binary_sensor.aral_status': { opening_times: [] } });
      await setupCard({}, station);
      await settle();

      const raised = { ...hass.states['sensor.aral_e5'], state: '1.929' };
      element.hass = { ...hass, states: { ...hass.states, 'sensor.aral_e5': raised } };
      await settle();
      element.setConfig({ ...config, show_price_changes: false });
      await settle();

      expect(openingTimesCalls().length).toBe(1);
    });

    it('should not ask again when a new card is built for the same stations', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      answerWith({ 'binary_sensor.aral_status': { opening_times: [] } });
      await setupCard({}, station);
      await settle();

      const rebuilt = document.createElement('tankerkoenig-card') as TankerkoenigCard;
      document.body.appendChild(rebuilt);
      rebuilt.hass = hass;
      rebuilt.setConfig(config);
      await rebuilt.updateComplete;
      await settle();
      document.body.removeChild(rebuilt);

      expect(openingTimesCalls().length).toBe(1);
    });

    it('should fall back to the attribute when the action knows no opening times', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states['binary_sensor.aral_status'].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      answerWith({ 'binary_sensor.aral_status': { opening_times: [] } });
      await setupCard({}, station);
      await settle();

      element.shadowRoot
        ?.querySelector('.badge')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      expect(element.shadowRoot?.querySelector('.opening-hours-callout')?.textContent).toContain('06:00-22:00');
    });

    it('should not call the action where Home Assistant does not offer it', async () => {
      delete hass.services;
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states['binary_sensor.aral_status'].attributes.opening_times = [
        { days: 'Mo-So', start_time: '00:00:00', end_time: '23:59:59' },
      ];
      await setupCard({}, station);
      await settle();

      expect(openingTimesCalls()).toEqual([]);
      expect(element.shadowRoot?.querySelector('.badge-247')).not.toBeNull();
    });

    it('should render the card when the action fails', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      (hass.callWS as Mock).mockRejectedValue(
        new Error('Service call requested response data but did not match any entities'),
      );
      await setupCard({}, station);
      await settle();

      expect(warn).toHaveBeenCalledWith('tankerkoenig-card: could not load opening times', expect.any(Error));
      expect(element.shadowRoot?.querySelectorAll('.station').length).toBe(1);
      warn.mockRestore();
    });
  });

  describe('Opening Times and Badges Options', () => {
    it('should render 24/7 badge when twenty_four_seven is true on status entity', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.twenty_four_seven = true;
      await setupCard({ show_24_7_badge: true }, station);

      const badge = element.shadowRoot?.querySelector('.badge-247');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe('24/7');
    });

    it('should render closing status badge when opening hours are configured on status entity', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'on');
      station.states[`binary_sensor.aral_status`].attributes.opening_hours = '06:00-22:00';

      const fakeNow = new Date();
      fakeNow.setHours(21);
      fakeNow.setMinutes(30);
      vi.useFakeTimers();
      vi.setSystemTime(fakeNow);

      await setupCard({ show_opening_status: true }, station);

      const badge = element.shadowRoot?.querySelector('.badge-closing-soon');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe('Closes soon');

      vi.useRealTimers();
    });

    it('should fall back to a plain open badge when no closing time is known', async () => {
      // 'Mo-Fr' hours with a station reported open on a Sunday: the parser finds no range
      // covering now, so there is no time to put in "Closes at {time}" - and the badge used
      // to be rendered with an empty slot where the time belongs.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'on');
      station.states['binary_sensor.aral_status'].attributes.opening_hours = 'Mo-Fr 06:00-22:00';

      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-07T12:00:00')); // a Sunday

      await setupCard({ show_opening_status: true }, station);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge?.textContent).toBe('Open');
      expect(badge?.textContent).not.toContain('Closes at');

      vi.useRealTimers();
    });

    it('should render the closing time on a 12-hour clock when the profile asks for one', async () => {
      hass.locale = { language: 'en', number_format: 'comma_decimal', time_format: '12' };
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'on');
      station.states['binary_sensor.aral_status'].attributes.opening_hours = '06:00-22:00';

      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-03T12:00:00'));

      await setupCard({ show_opening_status: true }, station);

      const badge = element.shadowRoot?.querySelector('.badge-open');
      expect(badge?.textContent).toBe('Closes at 10:00 PM');

      vi.useRealTimers();
    });

    it('should render opening times tooltip when badge is clicked and opening_hours is configured on status entity', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({}, station);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge).not.toBeNull();
      badge?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      const callout = element.shadowRoot?.querySelector('.opening-hours-callout');
      expect(callout).not.toBeNull();
      expect(callout?.querySelector('.opening-hours-days')?.textContent).toBe('Mon-Fri');
      expect(callout?.querySelector('.opening-hours-time')?.textContent).toBe('06:00-22:00');
    });

    it('should render 24/7 badge when whole_day attribute is true on status entity', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.whole_day = true;
      await setupCard({ show_24_7_badge: true }, station);

      const badge = element.shadowRoot?.querySelector('.badge-247');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe('24/7');
    });

    // Core publishes a station that never closes as a single Mo-So 00:00-23:59:59 opening time
    // and has no whole_day attribute. Reading 24/7 only off whole_day left such a station with an
    // ordinary "Closes at" badge.
    it('should render the 24/7 badge from an around-the-clock opening time without whole_day', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'on');
      station.states['binary_sensor.aral_status'].attributes.opening_times = [
        { days: 'Mo-So', start_time: '00:00:00', end_time: '23:59:59' },
      ];
      await setupCard({}, station);

      const badge = element.shadowRoot?.querySelector('.badge-247');
      expect(badge?.textContent).toBe('24/7');
      expect(element.shadowRoot?.querySelector('.badge-open')).toBeNull();
    });

    it('should not call a station 24/7 that is open around the clock on weekdays only', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' }, 'on');
      station.states['binary_sensor.aral_status'].attributes.opening_times = [
        { days: 'Mo-Fr', start_time: '00:00:00', end_time: '23:59:59' },
        { days: 'Samstag, Sonntag', start_time: '08:00:00', end_time: '20:00:00' },
      ];
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge-247')).toBeNull();
      expect(element.shadowRoot?.querySelector('.badge')).not.toBeNull();
    });

    it('should render opening times from opening_times array attribute on status entity when clicked', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.opening_times = [
        { days: 'Mo-Fr', start_time: '08:30:00', end_time: '19:00:00' },
        { days: 'Samstag', start_time: '08:30:00', end_time: '18:00:00' },
      ];
      await setupCard({}, station);

      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge).not.toBeNull();
      badge?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      const callout = element.shadowRoot?.querySelector('.opening-hours-callout');
      expect(callout).not.toBeNull();
      const lines = callout?.querySelectorAll('.opening-hours-line');
      expect(lines?.length).toBe(2);
      expect(lines?.[0].querySelector('.opening-hours-days')?.textContent).toBe('Mon-Fri');
      expect(lines?.[0].querySelector('.opening-hours-time')?.textContent).toBe('08:30-19:00');
      expect(lines?.[1].querySelector('.opening-hours-days')?.textContent).toBe('Saturday');
      expect(lines?.[1].querySelector('.opening-hours-time')?.textContent).toBe('08:30-18:00');
    });

    it('should open the opening times from the station name when the badge is hidden', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({ show_opening_status: false }, station);

      expect(element.shadowRoot?.querySelector('.badge')).toBeNull();
      const name = element.shadowRoot?.querySelector('.station-name');
      expect(name?.getAttribute('role')).toBe('button');
      name?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
      await element.updateComplete;

      expect(element.shadowRoot?.querySelector('.opening-hours-callout')?.textContent).toContain('06:00-22:00');
      expect(name?.getAttribute('aria-expanded')).toBe('true');
    });

    it('should leave the station name a plain label while the badge opens the hours', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({}, station);

      expect(element.shadowRoot?.querySelector('.badge')?.getAttribute('role')).toBe('button');
      expect(element.shadowRoot?.querySelector('.station-name')?.hasAttribute('role')).toBe(false);
    });

    it('should toggle opening times callout when status badge is clicked', async () => {
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states[`binary_sensor.aral_status`].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({}, station);

      // Verify callout is hidden initially
      let callout = element.shadowRoot?.querySelector('.opening-hours-callout');
      expect(callout).toBeNull();

      // Find and click the status badge
      const badge = element.shadowRoot?.querySelector('.badge');
      expect(badge).not.toBeNull();
      badge?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      // Verify callout is now visible
      callout = element.shadowRoot?.querySelector('.opening-hours-callout');
      expect(callout).not.toBeNull();
      expect(callout?.querySelector('.opening-hours-days')?.textContent).toBe('Mon-Fri');
      expect(callout?.querySelector('.opening-hours-time')?.textContent).toBe('06:00-22:00');

      // Click the badge again
      badge?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await element.updateComplete;

      // Verify callout is hidden again
      callout = element.shadowRoot?.querySelector('.opening-hours-callout');
      expect(callout).toBeNull();
    });

    it('should not come back with an open callout after the card is moved', async () => {
      // Edit mode moves a card in the DOM. The document listener that closes the callout does
      // not survive that, so an open callout came back with nothing left to dismiss it.
      const station = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
      station.states['binary_sensor.aral_status'].attributes.opening_hours = 'Mo-Fr 06:00-22:00';
      await setupCard({}, station);

      const open = async () => {
        element.shadowRoot
          ?.querySelector('.badge')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await element.updateComplete;
      };
      await open();
      expect(element.shadowRoot?.querySelector('.opening-hours-callout')).not.toBeNull();

      // The move itself: out of the document and straight back in.
      const parent = element.parentElement as HTMLElement;
      parent.removeChild(element);
      parent.appendChild(element);
      await element.updateComplete;

      expect(element.shadowRoot?.querySelector('.opening-hours-callout')).toBeNull();

      // And clicking outside still closes a callout opened after the move.
      await open();
      expect(element.shadowRoot?.querySelector('.opening-hours-callout')).not.toBeNull();
      document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await element.updateComplete;
      expect(element.shadowRoot?.querySelector('.opening-hours-callout')).toBeNull();
    });
  });
});

describe('localize', () => {
  it('should fall back to the base language for a regional variant', () => {
    const hass = { language: 'de-CH' } as HomeAssistant;
    expect(localize(hass, 'component.tankerkoenig-card.card.day_0')).toBe('Sonntag');
  });
});

describe('utils', () => {
  beforeEach(() => {
    utils.resetFailedLogoUrls();
  });

  describe('locale formatting', () => {
    const withLocale = (
      language: string,
      number_format: HomeAssistant['locale']['number_format'],
      time_format: HomeAssistant['locale']['time_format'],
    ): HomeAssistant => ({ language, locale: { language, number_format, time_format } }) as HomeAssistant;

    describe('formatPrice', () => {
      it('should split a three-decimal price into the main part and the superscript', () => {
        const price = utils.formatPrice('1.899', withLocale('en', 'comma_decimal', '24'));
        expect(price).toEqual({ main: '1.89', superscript: '9' });
      });

      it('should pad a state that carries no decimal point instead of throwing', () => {
        expect(utils.formatPrice('2', withLocale('en', 'comma_decimal', '24'))).toEqual({
          main: '2.00',
          superscript: '0',
        });
      });

      it('should use the German decimal comma', () => {
        expect(utils.formatPrice('1.899', withLocale('de', 'decimal_comma', '24'))).toEqual({
          main: '1,89',
          superscript: '9',
        });
      });

      it('should return null for a state that is not a number', () => {
        expect(utils.formatPrice('unavailable', withLocale('en', 'comma_decimal', '24'))).toBeNull();
      });

      it('should follow the language when the number format is language', () => {
        expect(utils.formatPrice('1.799', withLocale('en', 'language', '24'))).toEqual({
          main: '1.79',
          superscript: '9',
        });
        expect(utils.formatPrice('1.799', withLocale('de', 'language', '24'))).toEqual({
          main: '1,79',
          superscript: '9',
        });
      });

      it('should let an explicit number format override the language', () => {
        // The number format exists so it can differ from the UI language, in both directions.
        expect(utils.formatPrice('1.799', withLocale('de', 'comma_decimal', '24'))).toEqual({
          main: '1.79',
          superscript: '9',
        });
        expect(utils.formatPrice('1.799', withLocale('en', 'decimal_comma', '24'))).toEqual({
          main: '1,79',
          superscript: '9',
        });
        expect(utils.formatPrice('1.799', withLocale('en', 'space_comma', '24'))).toEqual({
          main: '1,79',
          superscript: '9',
        });
        expect(utils.formatPrice('1.799', withLocale('de', 'quote_decimal', '24'))).toEqual({
          main: '1.79',
          superscript: '9',
        });
      });

      it('should print a plain decimal point when the profile opts out', () => {
        expect(utils.formatPrice('1.799', withLocale('de', 'none', '24'))).toEqual({ main: '1.79', superscript: '9' });
      });

      it('should keep the grouping of the locale and still take the superscript from the decimals', () => {
        expect(utils.formatPrice('1234.567', withLocale('de', 'decimal_comma', '24'))).toEqual({
          main: '1.234,56',
          superscript: '7',
        });
        expect(utils.formatPrice('1234.567', withLocale('en', 'comma_decimal', '24'))).toEqual({
          main: '1,234.56',
          superscript: '7',
        });
        expect(utils.formatPrice('1234.567', withLocale('de', 'none', '24'))).toEqual({
          main: '1234.56',
          superscript: '7',
        });
      });
    });

    describe('pricePlaceholder', () => {
      it('should use the decimal separator of the number format', () => {
        const placeholder = utils.pricePlaceholder;
        expect(placeholder(withLocale('en', 'language', '24'))).toEqual({ main: '-.--', superscript: '-' });
        expect(placeholder(withLocale('de', 'language', '24'))).toEqual({ main: '-,--', superscript: '-' });
        expect(placeholder(withLocale('de', 'comma_decimal', '24'))).toEqual({ main: '-.--', superscript: '-' });
        expect(placeholder(withLocale('en', 'decimal_comma', '24'))).toEqual({ main: '-,--', superscript: '-' });
        expect(placeholder(withLocale('de', 'none', '24'))).toEqual({ main: '-.--', superscript: '-' });
      });
    });

    describe('formatTimeOfDay', () => {
      it('should render a 24-hour clock with a padded hour when the profile says 24', () => {
        // '24' is how Home Assistant serialises TimeFormat.twenty_four. It used to be
        // ignored entirely, so an en-US user asking for 24 hours still read AM/PM.
        expect(utils.formatTimeOfDay(6 * 60, withLocale('en', 'comma_decimal', '24'))).toBe('06:00');
        expect(utils.formatTimeOfDay(22 * 60, withLocale('en', 'comma_decimal', '24'))).toBe('22:00');
      });

      it('should render a 12-hour clock when the profile says 12', () => {
        // '12' is TimeFormat.am_pm, even for a German user who picked it deliberately.
        expect(utils.formatTimeOfDay(22 * 60, withLocale('de', 'decimal_comma', '12'))).toBe('10:00 PM');
      });

      it('should leave the choice to the locale for language and system', () => {
        expect(utils.formatTimeOfDay(22 * 60, withLocale('de', 'decimal_comma', 'language'))).toBe('22:00');
        expect(utils.usesTwelveHourClock(withLocale('de', 'decimal_comma', 'system'))).toBeUndefined();
      });
    });

    describe('formatNumber', () => {
      it('should honour the number format of the profile', () => {
        expect(utils.formatNumber(1234.5, withLocale('de', 'decimal_comma', '24'))).toBe('1.234,5');
        expect(utils.formatNumber(1234.5, withLocale('en', 'comma_decimal', '24'))).toBe('1,234.5');
      });

      it('should follow the language when the number format is language', () => {
        expect(utils.formatNumber(1234.5, withLocale('de', 'language', '24'))).toBe('1.234,5');
        expect(utils.formatNumber(1234.5, withLocale('en', 'language', '24'))).toBe('1,234.5');
      });

      it('should not format at all when the profile opts out', () => {
        expect(utils.formatNumber(1234.5, withLocale('de', 'none', '24'))).toBe('1234.5');
      });

      it('should still honour the requested decimals when the profile opts out', () => {
        // The opt-out used to go through toFixed(minimumFractionDigits), which ignored a
        // maximum and, without a minimum, printed the raw float.
        expect(utils.formatNumber(1.23456, withLocale('de', 'none', '24'), { maximumFractionDigits: 2 })).toBe('1.23');
        expect(utils.formatNumber(0.1 + 0.2, withLocale('de', 'none', '24'), { maximumFractionDigits: 3 })).toBe('0.3');
        expect(
          utils.formatNumber(2, withLocale('de', 'none', '24'), { minimumFractionDigits: 3, maximumFractionDigits: 3 }),
        ).toBe('2.000');
      });

      it('should fall back to a plain format instead of throwing for a language tag Intl rejects', () => {
        expect(utils.formatNumber(1234.5, withLocale('not a tag', 'language', '24'))).toBe('1234.5');
      });
    });
  });

  describe('resolveEntity', () => {
    const hassWith = (states: Record<string, unknown>): HomeAssistant => ({ states }) as HomeAssistant;
    const stateOf = (entity_id: string, state: string) =>
      ({ entity_id, state, attributes: {}, last_changed: '', last_updated: '' }) as HassEntity;

    it('should report not_found for an entity that is not in hass', () => {
      const resolved = utils.resolveEntity(hassWith({}), 'sensor.gone');
      expect(resolved.problem).toBe('not_found');
      expect(resolved.stateObj).toBeUndefined();
    });

    it('should report not_found for a missing entity id', () => {
      expect(utils.resolveEntity(hassWith({}), undefined).problem).toBe('not_found');
    });

    it('should report unavailable for both unavailable and unknown states', () => {
      const hass = hassWith({
        'sensor.a': stateOf('sensor.a', 'unavailable'),
        'sensor.b': stateOf('sensor.b', 'unknown'),
      });
      expect(utils.resolveEntity(hass, 'sensor.a').problem).toBe('unavailable');
      expect(utils.resolveEntity(hass, 'sensor.b').problem).toBe('unavailable');
    });

    it('should report not_numeric only when a number was asked for', () => {
      const hass = hassWith({ 'sensor.a': stateOf('sensor.a', 'closed') });
      expect(utils.resolveEntity(hass, 'sensor.a').problem).toBeUndefined();
      expect(utils.resolveEntity(hass, 'sensor.a', { numeric: true }).problem).toBe('not_numeric');
    });

    it('should hand back the parsed value for a numeric entity', () => {
      const hass = hassWith({ 'sensor.a': stateOf('sensor.a', '1.899') });
      expect(utils.resolveEntity(hass, 'sensor.a', { numeric: true }).value).toBe(1.899);
    });

    it('should localise each problem', () => {
      const hass = { language: 'en', states: {} } as unknown as HomeAssistant;
      expect(utils.entityProblemMessage(hass, utils.resolveEntity(hass, 'sensor.gone'))).toBe(
        'Entity not found: sensor.gone',
      );
      expect(utils.entityProblemMessage(hass, { entityId: 'sensor.a' })).toBe('');
    });
  });

  describe('handleLogoError', () => {
    it('should swap a broken logo for the inline placeholder', () => {
      const img = document.createElement('img');
      img.setAttribute('src', 'https://example.com/logo.png');

      utils.handleLogoError({ target: img } as unknown as Event);

      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
      expect(utils.FALLBACK_LOGO_URL.startsWith('data:image/svg+xml,')).toBe(true);
    });

    it('should fall back again after the image was recycled for another station', () => {
      const img = document.createElement('img');
      img.setAttribute('src', 'https://example.com/first.png');

      utils.handleLogoError({ target: img } as unknown as Event);
      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);

      // Lit recycles the <img> positionally when the list is reordered, so the same node
      // gets a different station's URL. That URL failing must fall back as well.
      img.setAttribute('src', 'https://example.com/second.png');
      utils.handleLogoError({ target: img } as unknown as Event);

      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
    });

    it('should not swap again when the placeholder itself reports an error', () => {
      const img = document.createElement('img');
      img.setAttribute('src', utils.FALLBACK_LOGO_URL);
      let assignments = 0;
      Object.defineProperty(img, 'src', {
        configurable: true,
        get: () => img.getAttribute('src') ?? '',
        set: () => {
          assignments += 1;
        },
      });

      utils.handleLogoError({ target: img } as unknown as Event);

      expect(assignments).toBe(0);
      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
    });
  });

  describe('resolveLogoUrl', () => {
    it('should pass through a URL that has not failed', () => {
      expect(utils.resolveLogoUrl('https://example.com/fine.png')).toBe('https://example.com/fine.png');
    });

    it('should resolve a URL that already failed to the placeholder', () => {
      const img = document.createElement('img');
      img.setAttribute('src', 'https://example.com/gone.png');
      utils.handleLogoError({ target: img } as unknown as Event);

      expect(utils.resolveLogoUrl('https://example.com/gone.png')).toBe(utils.FALLBACK_LOGO_URL);
    });

    describe('failure expiry', () => {
      const url = 'https://example.com/flaky.png';

      const failOnce = (): void => {
        const img = document.createElement('img');
        img.setAttribute('src', url);
        utils.handleLogoError({ target: img } as unknown as Event);
      };

      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('should still resolve to the placeholder shortly after the failure', () => {
        failOnce();

        vi.advanceTimersByTime(4 * 60 * 1000);

        expect(utils.resolveLogoUrl(url)).toBe(utils.FALLBACK_LOGO_URL);
      });

      it('should resolve to the URL again once the retry window has passed', () => {
        failOnce();
        expect(utils.resolveLogoUrl(url)).toBe(utils.FALLBACK_LOGO_URL);

        // A dashboard stays open for days; a transient outage must not pin the logo to the
        // placeholder forever, so the mark is forgotten once the retry window has elapsed.
        vi.advanceTimersByTime(5 * 60 * 1000);

        expect(utils.resolveLogoUrl(url)).toBe(url);
      });

      it('should re-arm the placeholder when the retried URL fails again', () => {
        failOnce();
        vi.advanceTimersByTime(5 * 60 * 1000);
        expect(utils.resolveLogoUrl(url)).toBe(url);

        failOnce();

        expect(utils.resolveLogoUrl(url)).toBe(utils.FALLBACK_LOGO_URL);
      });
    });
  });

  describe('getLogoUrl', () => {
    const LOGO_BASE_URL =
      'https://raw.githubusercontent.com/timmaurice/lovelace-tankerkoenig-card/main/src/gasstation_logos/';

    it('should return 404 logo if no brand is provided', () => {
      expect(utils.getLogoUrl()).toBe(`${LOGO_BASE_URL}404.png`);
      expect(utils.getLogoUrl('')).toBe(`${LOGO_BASE_URL}404.png`);
    });

    it('should format standard brand names correctly', () => {
      expect(utils.getLogoUrl('Aral')).toBe(`${LOGO_BASE_URL}aral.png`);
      expect(utils.getLogoUrl('Shell Station')).toBe(`${LOGO_BASE_URL}shell-station.png`);
      expect(utils.getLogoUrl('ESSO!')).toBe(`${LOGO_BASE_URL}esso.png`);
    });

    it('should map Globus variations to the base globus logo', () => {
      expect(utils.getLogoUrl('Globus Baumarkt Wittlich')).toBe(`${LOGO_BASE_URL}globus.png`);
      expect(utils.getLogoUrl('Globus SB-Warenhaus')).toBe(`${LOGO_BASE_URL}globus.png`);
      expect(utils.getLogoUrl('globus')).toBe(`${LOGO_BASE_URL}globus.png`);
    });

    it('should map Raiffeisen variations to the base raiffeisen logo', () => {
      expect(utils.getLogoUrl('Raiffeisen Mitte')).toBe(`${LOGO_BASE_URL}raiffeisen.png`);
      expect(utils.getLogoUrl('Raiffeisen-Tankstelle')).toBe(`${LOGO_BASE_URL}raiffeisen.png`);
      expect(utils.getLogoUrl('raiffeisen')).toBe(`${LOGO_BASE_URL}raiffeisen.png`);
    });

    it('should map Q1 variations to the base q1 logo', () => {
      expect(utils.getLogoUrl('Q1')).toBe(`${LOGO_BASE_URL}q1.png`);
      expect(utils.getLogoUrl('Q1 Automaten')).toBe(`${LOGO_BASE_URL}q1.png`);
      expect(utils.getLogoUrl('Q1 Automaten-Tankstelle')).toBe(`${LOGO_BASE_URL}q1.png`);
    });

    it('should transliterate umlauts instead of dropping them', () => {
      expect(utils.getLogoUrl('Grüne')).toBe(`${LOGO_BASE_URL}gruene.png`);
      expect(utils.getLogoUrl('Fläming Tank')).toBe(`${LOGO_BASE_URL}flaeming-tank.png`);
      expect(utils.getLogoUrl('Flaeming Tank')).toBe(`${LOGO_BASE_URL}flaeming-tank.png`);
      expect(utils.getLogoUrl('Größe Öl')).toBe(`${LOGO_BASE_URL}groesse-oel.png`);
    });

    it('should collapse repeated and trim surrounding dashes', () => {
      expect(utils.getLogoUrl('Roth- Energie')).toBe(`${LOGO_BASE_URL}roth-energie.png`);
      expect(utils.getLogoUrl('K+K Klaas & Kock')).toBe(`${LOGO_BASE_URL}kk-klaas-kock.png`);
      expect(utils.getLogoUrl(' Aral ')).toBe(`${LOGO_BASE_URL}aral.png`);
    });

    it('should map TotalEnergies variations to the base totalenergies logo', () => {
      expect(utils.getLogoUrl('TotalEnergies Autohof')).toBe(`${LOGO_BASE_URL}totalenergies.png`);
      expect(utils.getLogoUrl('TotalEnergies Truckstop')).toBe(`${LOGO_BASE_URL}totalenergies.png`);
      expect(utils.getLogoUrl('TOTAL')).toBe(`${LOGO_BASE_URL}total.png`);
    });

    it('should map brand aliases to their logo', () => {
      expect(utils.getLogoUrl('Tankstelle Grüne')).toBe(`${LOGO_BASE_URL}gruene.png`);
    });

    it('should resolve brands as the Tankerkönig API reports them to a bundled logo', () => {
      const brands = [
        'OKTAN',
        'Tankstelle Grüne',
        'Roth- Energie',
        'Q1',
        'Q1 Automaten-Tankstelle',
        'Q1 Scherer',
        'GULF',
        'TinQ',
        'TOTAL',
        'TotalEnergies',
        'TotalEnergies Autohof',
        'TotalEnergies Truckstop',
        'K+K Klaas & Kock',
        'RATIO',
      ];
      const bundledLogos = Object.keys(import.meta.glob('../src/gasstation_logos/*.png')).map((path) =>
        path.slice(path.lastIndexOf('/') + 1),
      );
      for (const brand of brands) {
        const file = utils.getLogoUrl(brand).slice(LOGO_BASE_URL.length);
        expect(bundledLogos, `${brand} -> ${file}`).toContain(file);
      }
    });

    it('should map bft variations to the base bft logo', () => {
      expect(utils.getLogoUrl('bft-Tankstelle')).toBe(`${LOGO_BASE_URL}bft.png`);
      expect(utils.getLogoUrl('BFT')).toBe(`${LOGO_BASE_URL}bft.png`);
    });

    it('should map PIN variations to the base pin logo', () => {
      expect(utils.getLogoUrl('PIN Service-Station')).toBe(`${LOGO_BASE_URL}pin.png`);
      expect(utils.getLogoUrl('PIN')).toBe(`${LOGO_BASE_URL}pin.png`);
    });

    it('should render a brand logo through the failure guard without looping', () => {
      // Brand lookup and failure handling share the same `src`: `getLogoUrl` produces the URL
      // and `resolveLogoUrl` decides what actually reaches the `<img>`. A brand added to the
      // prefix list must therefore keep both halves working — it resolves to its own logo while
      // the host is fine, and a failure swaps in the inline placeholder instead of another
      // remote URL on the same, unreachable host, which is what used to reload forever.
      const url = utils.getLogoUrl('PIN Service-Station');
      expect(url).toBe(`${LOGO_BASE_URL}pin.png`);
      expect(utils.resolveLogoUrl(url)).toBe(url);

      const img = document.createElement('img');
      img.setAttribute('src', url);
      utils.handleLogoError({ target: img } as unknown as Event);

      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
      expect(utils.FALLBACK_LOGO_URL.startsWith('data:image/svg+xml,')).toBe(true);
      // A re-render must not write the known-broken URL back over the placeholder.
      expect(utils.resolveLogoUrl(url)).toBe(utils.FALLBACK_LOGO_URL);

      // The placeholder cannot fail, and were it to reach the handler anyway it must not
      // schedule another load.
      utils.handleLogoError({ target: img } as unknown as Event);
      expect(img.getAttribute('src')).toBe(utils.FALLBACK_LOGO_URL);
    });
  });

  describe('translateDays', () => {
    const hassWith = (language: string) => ({ language }) as HomeAssistant;

    it('should keep an abbreviated range abbreviated', () => {
      // 'Mo-Fr' became 'Monday-Friday', several times wider than the source text, and the
      // callout it lives in is narrow.
      expect(utils.translateDays('Mo-Fr', hassWith('en'))).toBe('Mon-Fri');
      expect(utils.translateDays('Mo-Fr', hassWith('de'))).toBe('Mo-Fr');
    });

    it('should not use the accusative day form in a Ukrainian range', () => {
      // day_6 is 'суботу' - the form the 'opens on ...' badge needs, which reads wrong on
      // its own in a range.
      expect(utils.translateDays('Sa', hassWith('uk'))).toBe('Сб');
      expect(utils.translateDays('Mo-So', hassWith('uk'))).toBe('Пн-Нд');
    });

    it('should still write out a day the source writes out', () => {
      expect(utils.translateDays('Samstag', hassWith('en'))).toBe('Saturday');
      expect(utils.translateDays('Feiertag', hassWith('en'))).toBe('Holiday');
    });
  });

  describe('parseOpeningHours', () => {
    it('should parse simple daily opening hours correctly', () => {
      const rules = utils.parseOpeningHours('06:00 - 22:00');
      expect(rules.length).toBe(1);
      expect(rules[0].days).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(rules[0].ranges).toEqual([{ startMin: 360, endMin: 1320 }]);
    });

    it('should parse day-specific opening hours correctly', () => {
      const rules = utils.parseOpeningHours('Mo-Fr: 06:00-22:00, Sa-So 08:00-20:00');
      expect(rules.length).toBe(2);
      expect(rules[0].days).toEqual([1, 2, 3, 4, 5]);
      expect(rules[0].ranges).toEqual([{ startMin: 360, endMin: 1320 }]);
      expect(rules[1].days).toEqual([6, 0]);
      expect(rules[1].ranges).toEqual([{ startMin: 480, endMin: 1200 }]);
    });
    it('should not let holiday hours dictate Sunday', () => {
      // 'Feiertag' used to map onto Sunday, so a station closed on Sundays was reported as
      // opening at 08:00 every Sunday because of its holiday line.
      const rules = utils.parseOpeningHours('Mo-Sa: 06:00-22:00, Feiertag: 08:00-20:00');
      expect(rules.length).toBe(2);
      expect(rules[0].days).toEqual([1, 2, 3, 4, 5, 6]);
      expect(rules[1].days).toEqual([]);
    });

    it('should still treat unreadable day names as daily', () => {
      const rules = utils.parseOpeningHours('Immer: 06:00-22:00');
      expect(rules[0].days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it('should read the day names people type into free text', () => {
      expect(utils.parseOpeningHours('Mo - Fr 06:00-22:00')[0].days).toEqual([1, 2, 3, 4, 5]);
      expect(utils.parseOpeningHours('werktags 06:00-22:00')[0].days).toEqual([1, 2, 3, 4, 5, 6]);
      expect(utils.parseOpeningHours('täglich 06:00-22:00')[0].days).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(utils.parseOpeningHours('Sa und So 08:00-20:00')[0].days).toEqual([6, 0]);
    });

    it('should read "Sonn- und Feiertags" and "Wochentags"', () => {
      expect(utils.parseOpeningHours('Sonn- und Feiertags 06:00-22:00')[0].days).toEqual([0]);
      expect(utils.parseOpeningHours('Wochentags 06:00-22:00')[0].days).toEqual([1, 2, 3, 4, 5]);
      const rules = utils.parseOpeningHours('Mo-Fr 08:00-18:00; Sonn- und Feiertags 06:00-22:00');
      // Monday 05:00: the weekday hours apply, not the Sunday ones.
      expect(utils.getOpeningStatus(rules, false, new Date('2026-11-23T05:00:00'))).toMatchObject({
        timeMinutes: 8 * 60,
      });
    });

    it('should drop a rule it only half understands instead of guessing', () => {
      // Reading only 'täglich' and 'So' out of this turned it into Sunday only - the opposite.
      expect(utils.parseOpeningHours('täglich bis auf So 06:00-22:00')[0].days).toEqual([]);
      const rules = utils.parseOpeningHours('werktags 06:00-22:00; So 08:00-20:00');
      // Sunday 05:00: the Sunday hours apply, not the weekday ones.
      expect(utils.getOpeningStatus(rules, false, new Date('2026-11-15T05:00:00'))).toMatchObject({
        status: 'opening_soon',
        timeMinutes: 8 * 60,
      });
    });

    it('should take the days after "außer" away', () => {
      expect(utils.parseOpeningHours('täglich außer So 06:00-22:00')[0]).toMatchObject({ days: [1, 2, 3, 4, 5, 6] });
      expect(
        utils.parseRawOpeningTimes([
          { days: 'Täglich ausser Sonn- und Feiertagen', start_time: '07:00:00', end_time: '21:00:00' },
        ])[0],
      ).toMatchObject({ days: [1, 2, 3, 4, 5, 6], holidays: false });
      expect(utils.parseOpeningHours('außer Mo 06:00-22:00')[0].days).toEqual([0, 2, 3, 4, 5, 6]);
    });

    it('should follow the holiday rules on a public holiday', () => {
      // 2026-12-25 is a Friday and a holiday; 2026-12-24 a Thursday.
      const holidays = new Set(['2026-12-25']);
      const star = utils.parseRawOpeningTimes([
        { days: 'Mo-Fr', start_time: '06:00:00', end_time: '22:00:00' },
        { days: 'Samstag', start_time: '07:00:00', end_time: '22:00:00' },
        { days: 'Sonntag, Feiertag', start_time: '08:30:00', end_time: '22:00:00' },
      ]);
      expect(star[2]).toMatchObject({ days: [0], holidays: true });
      // Thursday night: tomorrow is a holiday, so it opens at the holiday time.
      expect(utils.getOpeningStatus(star, false, new Date('2026-12-24T23:00:00'), holidays)).toMatchObject({
        status: 'opening_soon',
        timeMinutes: 8 * 60 + 30,
        dayLabel: 'tomorrow',
      });
      // Without the calendar it is an ordinary Friday.
      expect(utils.getOpeningStatus(star, false, new Date('2026-12-24T23:00:00'))).toMatchObject({
        timeMinutes: 6 * 60,
      });

      // Closed on holidays: on the holiday morning it opens the next working day.
      const supermarket = utils.parseRawOpeningTimes([
        { days: 'Täglich ausser Sonn- und Feiertagen', start_time: '07:00:00', end_time: '21:00:00' },
      ]);
      expect(utils.getOpeningStatus(supermarket, false, new Date('2026-12-25T06:00:00'), holidays)).toMatchObject({
        status: 'opening_soon',
        timeMinutes: 7 * 60,
        dayLabel: 'tomorrow',
      });
      expect(utils.getOpeningStatus(supermarket, true, new Date('2026-12-24T12:00:00'), holidays)).toMatchObject({
        status: 'open',
        timeMinutes: 21 * 60,
      });
    });

    it('should keep the holidays when the sensor still says open after closing time', () => {
      // Thursday 24 December 21:10, the sensor has not caught up yet. 25 and 26 December are
      // holidays and 27 December a Sunday, so the station opens on Monday, not tomorrow.
      const holidays = new Set(['2026-12-25', '2026-12-26']);
      const supermarket = utils.parseRawOpeningTimes([
        { days: 'Täglich ausser Sonn- und Feiertagen', start_time: '07:00:00', end_time: '21:00:00' },
      ]);
      const now = new Date('2026-12-24T21:10:00');
      const closed = utils.getOpeningStatus(supermarket, false, now, holidays);
      expect(closed).toMatchObject({ timeMinutes: 7 * 60, dayLabel: '1' });
      expect(utils.getOpeningStatus(supermarket, true, now, holidays)).toEqual(closed);
    });

    it('should parse comma-separated days correctly', () => {
      const rules = utils.parseOpeningHours('Mo, Di, Mi: 07:00-20:00');
      expect(rules.length).toBe(1);
      expect(rules[0].days).toEqual([1, 2, 3]);
      expect(rules[0].ranges).toEqual([{ startMin: 420, endMin: 1200 }]);
    });
  });

  describe('getOpeningStatus', () => {
    it('should return closes_soon when within 60 minutes of closing', () => {
      const rules = utils.parseOpeningHours('06:00-22:00');
      const now = new Date();
      now.setHours(21);
      now.setMinutes(30);
      const res = utils.getOpeningStatus(rules, true, now);
      expect(res.status).toBe('closing_soon');
      expect(res.timeMinutes).toBe(22 * 60);
    });

    it('should show closed right after closing time while the sensor still says open', () => {
      // 2026-11-24 is a Tuesday; the sensor has not refreshed since before 22:00 (#146).
      const rules = utils.parseOpeningHours('06:00-22:00');
      expect(utils.getOpeningStatus(rules, true, new Date('2026-11-24T22:00:00'))).toEqual({
        status: 'opening_soon',
        timeMinutes: 6 * 60,
        dayLabel: 'tomorrow',
      });
      // Long past closing the sensor is trusted again (it may know about a late opening).
      expect(utils.getOpeningStatus(rules, true, new Date('2026-11-24T23:30:00'))).toEqual({ status: 'open' });
    });

    it('should not announce a closing time for a day that runs into the next one', () => {
      // Open around the clock Monday to Saturday, shorter on Sunday: not 24/7, but Monday
      // night does not close. It used to read "closes at 23:59" all day and "closes soon"
      // from 23:00 (2026-11-23 is a Monday).
      const rules = utils.parseRawOpeningTimes([
        { days: 'Mo-Sa', start_time: '00:00:00', end_time: '23:59:59' },
        { days: 'So', start_time: '06:00:00', end_time: '22:00:00' },
      ]);
      expect(utils.getOpeningStatus(rules, true, new Date('2026-11-23T23:30:00'))).toEqual({ status: 'open' });
      expect(utils.getOpeningStatus(rules, true, new Date('2026-11-23T10:00:00'))).toEqual({ status: 'open' });
      // Saturday night does close: Sunday only opens at 06:00.
      expect(utils.getOpeningStatus(rules, true, new Date('2026-11-28T23:30:00')).status).toBe('closing_soon');
    });

    it('should handle opening times that run past midnight', () => {
      // 2026-11-24 is a Tuesday.
      const night = utils.parseRawOpeningTimes([{ days: 'Mo-Fr', start_time: '22:00:00', end_time: '06:00:00' }]);
      expect(utils.getOpeningStatus(night, true, new Date('2026-11-24T02:00:00'))).toEqual({
        status: 'open',
        timeMinutes: 6 * 60,
      });
      expect(utils.getOpeningStatus(night, true, new Date('2026-11-24T05:30:00'))).toEqual({
        status: 'closing_soon',
        timeMinutes: 6 * 60,
        minutesLeft: 30,
      });
      expect(utils.getOpeningStatus(night, false, new Date('2026-11-24T21:00:00'))).toEqual({
        status: 'opening_soon',
        timeMinutes: 22 * 60,
        dayLabel: 'today',
      });

      const untilMidnight = utils.parseRawOpeningTimes([
        { days: 'Mo-So', start_time: '06:00:00', end_time: '00:00:00' },
      ]);
      expect(utils.getOpeningStatus(untilMidnight, true, new Date('2026-11-24T23:30:00'))).toEqual({
        status: 'closing_soon',
        timeMinutes: 0,
        minutesLeft: 30,
      });
    });

    it('should return open normally when not close to closing time', () => {
      const rules = utils.parseOpeningHours('06:00-22:00');
      const now = new Date();
      now.setHours(12);
      now.setMinutes(0);
      const res = utils.getOpeningStatus(rules, true, now);
      expect(res.status).toBe('open');
    });

    it('should return opening_soon with today label if it opens later today', () => {
      const rules = utils.parseOpeningHours('08:00-22:00');
      const now = new Date();
      now.setHours(6);
      now.setMinutes(0);
      const res = utils.getOpeningStatus(rules, false, now);
      expect(res.status).toBe('opening_soon');
      expect(res.dayLabel).toBe('today');
      expect(res.timeMinutes).toBe(8 * 60);
    });

    it('should return opening_soon with tomorrow label if it opens tomorrow', () => {
      const rules = utils.parseOpeningHours('Mo-Fr 08:00-22:00');
      // Set to a Tuesday evening (2026-06-02 is Tuesday)
      const fakeNow = new Date('2026-06-02T23:00:00');
      const res = utils.getOpeningStatus(rules, false, fakeNow);
      expect(res.status).toBe('opening_soon');
      expect(res.dayLabel).toBe('tomorrow');
      expect(res.timeMinutes).toBe(8 * 60);
    });
  });
});

describe('fitPrices', () => {
  it('should keep prices at full size where they fit', () => {
    expect(utils.fitPrices(200, 180)).toBe(1);
  });

  it('should shrink prices a little where that is enough', () => {
    expect(utils.fitPrices(134, 144)).toBe(0.93);
  });

  it('should stack prices that would have to shrink further', () => {
    expect(utils.fitPrices(135, 214)).toBe('stacked');
  });

  it('should leave prices alone before they were measured', () => {
    expect(utils.fitPrices(50, 0)).toBe(1);
  });
});

describe('isOpenAroundTheClock', () => {
  const raw = (...times: [string, string, string][]) =>
    utils.parseRawOpeningTimes(times.map(([days, start_time, end_time]) => ({ days, start_time, end_time })));

  it('should accept the single opening time Home Assistant publishes for a 24/7 station', () => {
    expect(utils.isOpenAroundTheClock(raw(['Mo-So', '00:00:00', '23:59:59']))).toBe(true);
  });

  it('should accept 23:59 and 00:00 as the end of a day that never closes', () => {
    expect(utils.isOpenAroundTheClock(raw(['Mo-So', '00:00:00', '23:59:00']))).toBe(true);
    expect(utils.isOpenAroundTheClock(raw(['täglich', '00:00:00', '00:00:00']))).toBe(true);
  });

  it('should accept a week that is covered by several entries together', () => {
    expect(
      utils.isOpenAroundTheClock(raw(['Mo-Fr', '00:00:00', '24:00:00'], ['Samstag, Sonntag', '00:00:00', '24:00:00'])),
    ).toBe(true);
  });

  it('should reject a week with a day left out or a day that closes', () => {
    expect(utils.isOpenAroundTheClock(raw(['Mo-Sa', '00:00:00', '24:00:00']))).toBe(false);
    expect(utils.isOpenAroundTheClock(raw(['Mo-So', '06:00:00', '24:00:00']))).toBe(false);
    expect(utils.isOpenAroundTheClock(raw(['Feiertag', '00:00:00', '24:00:00']))).toBe(false);
  });

  it('should reject a station without opening times', () => {
    expect(utils.isOpenAroundTheClock([])).toBe(false);
  });

  it('should read the same off an opening_hours string', () => {
    expect(utils.isOpenAroundTheClock(utils.parseOpeningHours('Mo-So 00:00-24:00'))).toBe(true);
  });
});

describe('Raw opening times', () => {
  it('should format the opening times Home Assistant publishes', () => {
    expect(
      utils.formatRawOpeningTimes([
        { days: 'Mo-Fr', start_time: '06:00:00', end_time: '22:00:00' },
        { days: 'Sa-So', start_time: '08:00:00', end_time: '20:00:00' },
      ]),
    ).toBe('Mo-Fr: 06:00-22:00 • Sa-So: 08:00-20:00');
  });

  it('should skip an entry without times, as the parser does', () => {
    // Calling .split on the missing time threw inside render() and blanked the whole card.
    const times = [
      { days: 'Mo-Fr', start_time: '06:00:00', end_time: '22:00:00' },
      { days: 'Sa' } as utils.RawOpeningTime,
    ];
    expect(utils.formatRawOpeningTimes(times)).toBe('Mo-Fr: 06:00-22:00');
    expect(utils.parseRawOpeningTimes(times)).toHaveLength(1);
  });
});

describe('Duplicate resource registration', () => {
  it('does not throw when the bundle is evaluated a second time', async () => {
    // An install that collected a duplicate Lovelace resource loads this bundle
    // twice. @customElement defines unconditionally, so the second evaluation
    // threw during module evaluation and the card never registered at all.
    vi.resetModules();
    await expect(import('../src/tankerkoenig-card')).resolves.toBeDefined();
  });

  it('registers the card in customCards only once', async () => {
    vi.resetModules();
    await import('../src/tankerkoenig-card');

    const entries = (window.customCards ?? []).filter((card) => card.type === 'tankerkoenig-card');
    expect(entries).toHaveLength(1);
  });

  it('asks the card picker for a preview', async () => {
    // Without `preview: true` the picker shows the card as a bare name and description.
    await import('../src/tankerkoenig-card');

    const entry = (window.customCards ?? []).find((card) => card.type === 'tankerkoenig-card');
    expect(entry?.preview).toBe(true);
  });
});

describe('Translations', () => {
  const languages = ['de', 'en', 'it', 'uk'] as const;

  const flatten = (value: unknown, prefix = ''): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, child]) => flatten(child, prefix ? `${prefix}.${key}` : key))
      : [prefix];

  it('should carry the same keys in every language', async () => {
    // German was missing editor.show_address, which English and Ukrainian both had, so a
    // German user fell through to the English label for it.
    const files = await Promise.all(languages.map((language) => import(`../src/translation/${language}.json`)));
    const keys = files.map((file) => flatten(file.default).sort());

    for (let i = 1; i < keys.length; i++) {
      expect(keys[0]).toEqual(keys[i]);
    }
  });

  it('should label hide_unavailable_stations by what the card actually does', async () => {
    // The key is named for availability but the card hides stations that are closed, which is
    // what the README documents. The label used to say "Hide Unavailable Stations".
    const [de, en, itLocale, uk] = await Promise.all(
      languages.map((language) => import(`../src/translation/${language}.json`)),
    );

    expect(en.default.editor.hide_unavailable_stations).toMatch(/closed/i);
    expect(de.default.editor.hide_unavailable_stations).toMatch(/geschlossen/i);
    expect(itLocale.default.editor.hide_unavailable_stations).toMatch(/chiuse/i);
    expect(uk.default.editor.hide_unavailable_stations).toMatch(/зачинен/i);
  });
});

interface MockOsservaprezziOptions {
  id: string;
  name: string;
  brand: string;
  address?: string;
  municipality?: string;
  province?: string;
  latitude?: number;
  longitude?: number;
  fuels: Array<{
    key: string;
    name: string;
    mode: 'self' | 'served';
    price: string;
    unit?: string;
    direction?: 'up' | 'down' | 'unchanged' | 'new';
    stale?: boolean;
    lastUpdate?: string;
  }>;
  status?: {
    state: 'on' | 'off' | 'unavailable';
    scheduleStatus: 'always_open' | 'scheduled' | 'closed' | 'unavailable';
    todaySchedule?: string | null;
  };
  nextChange?: {
    state: string;
    changeType: 'opens_at' | 'closes_at' | 'always_open' | 'no_schedule' | 'no_opening';
  };
}

const createMockOsservaprezziStation = (opts: MockOsservaprezziOptions) => {
  const device_id = `device-op-${opts.id}`;
  const states: HomeAssistant['states'] = {};
  const entities: HomeAssistant['entities'] = {};
  const devices: HomeAssistant['devices'] = {};

  devices[device_id] = {
    id: device_id,
    name: opts.name,
    identifiers: [['osservaprezzi_carburanti', opts.id]],
  };

  for (const fuel of opts.fuels) {
    const entity_id = `sensor.${opts.id}_${fuel.key}`;
    entities[entity_id] = { entity_id, device_id, platform: 'osservaprezzi_carburanti' };
    states[entity_id] = {
      entity_id,
      state: fuel.price,
      attributes: {
        friendly_name: `${opts.name} ${fuel.name} ${fuel.mode}`,
        fuel_type_name: fuel.name,
        service_mode: fuel.mode,
        station_name: opts.name,
        station_brand: opts.brand,
        station_address: opts.address ?? 'VIA ROMA 1 - 00100 ROMA (RM)',
        unit_of_measurement: fuel.unit ?? '€/L',
        price_direction: fuel.direction ?? 'unchanged',
        price_is_stale: fuel.stale ?? false,
        last_update: fuel.lastUpdate ?? '2026-06-08T08:30:00+02:00',
      },
      last_changed: '2026-06-08T08:30:00Z',
      last_updated: '2026-06-08T08:30:00Z',
    };
  }

  const locationId = `sensor.${opts.id}_location`;
  entities[locationId] = { entity_id: locationId, device_id, platform: 'osservaprezzi_carburanti' };
  states[locationId] = {
    entity_id: locationId,
    state: opts.address ?? 'VIA ROMA 1 - 00100 ROMA (RM)',
    attributes: {
      friendly_name: `${opts.name} Posizione`,
      station_name: opts.name,
      station_brand: opts.brand,
      station_address: opts.address ?? 'VIA ROMA 1 - 00100 ROMA (RM)',
      latitude: opts.latitude ?? 41.9028,
      longitude: opts.longitude ?? 12.4964,
      municipality: opts.municipality ?? 'ROMA',
      province: opts.province ?? 'RM',
    },
    last_changed: '2026-06-08T08:30:00Z',
    last_updated: '2026-06-08T08:30:00Z',
  };

  if (opts.status) {
    const statusId = `binary_sensor.${opts.id}_aperta`;
    entities[statusId] = { entity_id: statusId, device_id, platform: 'osservaprezzi_carburanti' };
    states[statusId] = {
      entity_id: statusId,
      state: opts.status.state,
      attributes: {
        friendly_name: `${opts.name} Aperta`,
        today_schedule_status: opts.status.scheduleStatus,
        today_schedule: opts.status.todaySchedule ?? null,
      },
      last_changed: '2026-06-08T08:30:00Z',
      last_updated: '2026-06-08T08:30:00Z',
    };
  }

  if (opts.nextChange) {
    const nextChangeId = `sensor.${opts.id}_prossimo_cambio_orario`;
    entities[nextChangeId] = { entity_id: nextChangeId, device_id, platform: 'osservaprezzi_carburanti' };
    states[nextChangeId] = {
      entity_id: nextChangeId,
      state: opts.nextChange.state,
      attributes: {
        friendly_name: `${opts.name} Prossimo Cambio Orario`,
        device_class: 'timestamp',
        change_type: opts.nextChange.changeType,
      },
      last_changed: '2026-06-08T08:30:00Z',
      last_updated: '2026-06-08T08:30:00Z',
    };
  }

  return { entities, states, devices, device_id };
};

describe('Osservaprezzi Carburanti compatibility', () => {
  let element: TankerkoenigCard;
  let hass: HomeAssistant;

  beforeEach(() => {
    clearOpeningTimesCache();
    hass = {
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
      callWS: vi.fn(),
    } as HomeAssistant;

    element = document.createElement('tankerkoenig-card') as TankerkoenigCard;
    document.body.appendChild(element);
    utils.resetFailedLogoUrls();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.removeChild(element);
  });

  it('renders Osservaprezzi defaults (Self + served-only GPL/Metano) with €/L and €/kg units', async () => {
    const eni = createMockOsservaprezziStation({
      id: 'eni_roma',
      name: 'Eni Station Roma',
      brand: 'Eni',
      fuels: [
        { key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.799' },
        { key: 'benzina_served', name: 'Benzina', mode: 'served', price: '1.999' },
        { key: 'gasolio_self', name: 'Gasolio', mode: 'self', price: '1.699' },
        { key: 'gpl_servito', name: 'GPL', mode: 'served', price: '0.729' },
        { key: 'metano_servito', name: 'Metano', mode: 'served', price: '1.259', unit: '€/kg' },
      ],
    });

    hass.entities = eni.entities;
    hass.states = eni.states;
    hass.devices = eni.devices;
    element.hass = hass;
    element.setConfig({ type: 'custom:tankerkoenig-card', stations: [eni.device_id] });
    await element.updateComplete;

    const labels = Array.from(element.shadowRoot?.querySelectorAll('.fuel-type') ?? []).map((el) =>
      el.textContent?.trim(),
    );
    expect(labels).toEqual(['Benzina Self', 'Gasolio Self', 'GPL Servito', 'Metano Servito']);

    const prices = Array.from(element.shadowRoot?.querySelectorAll('.price') ?? []).map((el) => el.textContent?.trim());
    expect(prices).toEqual(['1,799€/L', '1,699€/L', '0,729€/L', '1,259€/kg']);
  });

  it('supports explicit fuel_types including _servito normalization, sorting, and cheapest filter', async () => {
    const eni = createMockOsservaprezziStation({
      id: 'eni',
      name: 'Eni',
      brand: 'Eni',
      fuels: [
        { key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.849' },
        { key: 'benzina_servito', name: 'Benzina', mode: 'served', price: '2.049' },
      ],
    });
    const q8 = createMockOsservaprezziStation({
      id: 'q8',
      name: 'Q8 Easy',
      brand: 'Q8',
      fuels: [
        { key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.759' },
        { key: 'benzina_servito', name: 'Benzina', mode: 'served', price: '1.959' },
      ],
    });

    hass.entities = { ...eni.entities, ...q8.entities };
    hass.states = { ...eni.states, ...q8.states };
    hass.devices = { ...eni.devices, ...q8.devices };
    element.hass = hass;
    element.setConfig({
      type: 'custom:tankerkoenig-card',
      stations: [eni.device_id, q8.device_id],
      fuel_types: ['benzina_self', 'benzina_servito'],
      sort_by: 'benzina_self',
      show_only_cheapest: true,
      show_only_cheapest_count: 1,
    });
    await element.updateComplete;

    const names = Array.from(element.shadowRoot?.querySelectorAll('.station-name') ?? []).map((el) =>
      el.textContent?.trim(),
    );
    expect(names).toEqual(['Q8 Easy']);
    const labels = Array.from(element.shadowRoot?.querySelectorAll('.fuel-type') ?? []).map((el) =>
      el.textContent?.trim(),
    );
    expect(labels).toEqual(['Benzina Self', 'Benzina Servito']);
  });

  it('renders native price_direction, price_is_stale indicator, and MIMIT last_update', async () => {
    const ip = createMockOsservaprezziStation({
      id: 'ip',
      name: 'IP Matic',
      brand: 'IP',
      fuels: [
        {
          key: 'benzina_self',
          name: 'Benzina',
          mode: 'self',
          price: '1.789',
          direction: 'down',
          stale: false,
          lastUpdate: '2026-06-08T10:15:00',
        },
        {
          key: 'gasolio_self',
          name: 'Gasolio',
          mode: 'self',
          price: '1.689',
          direction: 'up',
          stale: true,
          lastUpdate: '2026-05-01T09:00:00',
        },
      ],
    });

    hass.entities = ip.entities;
    hass.states = ip.states;
    hass.devices = ip.devices;
    element.hass = hass;
    element.setConfig({
      type: 'custom:tankerkoenig-card',
      stations: [ip.device_id],
      show_price_changes: true,
      show_last_updated: true,
    });
    await element.updateComplete;

    expect(
      element.shadowRoot?.querySelector('.fuel-benzina_self .price-change-indicator')?.classList.contains('price-down'),
    ).toBe(true);
    expect(
      element.shadowRoot?.querySelector('.fuel-gasolio_self .price-change-indicator')?.classList.contains('price-up'),
    ).toBe(true);

    const gasolioTile = element.shadowRoot?.querySelector('.fuel-gasolio_self');
    expect(gasolioTile?.classList.contains('price-stale')).toBe(true);
    expect(gasolioTile?.getAttribute('title')).toBe('Prezzo obsoleto');
    expect(gasolioTile?.querySelector('.price-stale-indicator')).not.toBeNull();
    expect(element.shadowRoot?.querySelector('.fuel-benzina_self')?.querySelector('.price-stale-indicator')).toBeNull();

    // No recorder history WS call for Osservaprezzi-only stations
    expect(hass.callWS).not.toHaveBeenCalled();

    const lastUpdated = element.shadowRoot?.querySelector('.last-updated')?.textContent?.trim();
    expect(lastUpdated).toContain('08');
  });

  it('renders 24/7, next_change badges, today_schedule callout, and omits unknown badge when no status sensor exists', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-08T18:20:00'));

    const h24 = createMockOsservaprezziStation({
      id: 'h24',
      name: 'Eni H24',
      brand: 'Eni',
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.799' }],
      status: { state: 'on', scheduleStatus: 'always_open', todaySchedule: '24/7' },
      nextChange: { state: '', changeType: 'always_open' },
    });

    const closingSoon = createMockOsservaprezziStation({
      id: 'closing',
      name: 'Tamoil',
      brand: 'Tamoil',
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.809' }],
      status: { state: 'on', scheduleStatus: 'scheduled', todaySchedule: '08:00-19:00' },
      nextChange: { state: '2026-06-08T19:00:00', changeType: 'closes_at' },
    });

    const noHours = createMockOsservaprezziStation({
      id: 'nohours',
      name: 'Pompa Bianca',
      brand: 'PompeBianche',
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.749' }],
    });

    hass.entities = { ...h24.entities, ...closingSoon.entities, ...noHours.entities };
    hass.states = { ...h24.states, ...closingSoon.states, ...noHours.states };
    hass.devices = { ...h24.devices, ...closingSoon.devices, ...noHours.devices };
    element.hass = hass;
    element.setConfig({
      type: 'custom:tankerkoenig-card',
      stations: [h24.device_id, closingSoon.device_id, noHours.device_id],
    });
    await element.updateComplete;

    const stationEls = Array.from(element.shadowRoot?.querySelectorAll('.station') ?? []);
    expect(stationEls[0].querySelector('.badge')?.textContent?.trim()).toBe('24/7');
    expect(stationEls[1].querySelector('.badge')?.textContent?.trim()).toBe('Chiude presto');
    expect(stationEls[2].querySelector('.badge')).toBeNull();

    // Clicking the badge of the scheduled station expands today_schedule in the callout
    (stationEls[1].querySelector('.badge') as HTMLElement).click();
    await element.updateComplete;
    const callout = element.shadowRoot?.querySelector('.opening-hours-callout');
    expect(callout?.textContent).toContain('Oggi');
    expect(callout?.textContent).toContain('08:00-19:00');
  });

  it('parses MIMIT station_address and uses StationLocationSensor coordinates for map links', async () => {
    const conad = createMockOsservaprezziStation({
      id: 'conad',
      name: 'Conad Self',
      brand: 'Conad',
      address: 'BORGHESANO LUCCHESE 2 - 00146 ROMA (RM)',
      latitude: 41.855,
      longitude: 12.444,
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.759' }],
    });

    hass.entities = conad.entities;
    hass.states = conad.states;
    hass.devices = conad.devices;
    element.hass = hass;
    element.setConfig({
      type: 'custom:tankerkoenig-card',
      stations: [conad.device_id],
      clickable_addresses: true,
      map_provider: 'waze',
    });
    await element.updateComplete;

    const link = element.shadowRoot?.querySelector('.address-link') as HTMLAnchorElement;
    expect(link?.textContent?.trim()).toBe('Borghesano Lucchese 2, 00146 Roma (RM)');
    expect(link?.getAttribute('href')).toBe('https://waze.com/ul?ll=41.855,12.444&navigate=yes');
  });

  it('scopes tankerkoenig WS calls exclusively to Tankerkönig stations on mixed cards', async () => {
    const tk = createMockStation('aral', 'ARAL', 'ARAL', { e5: '1.899' });
    for (const [id, entry] of Object.entries(tk.entities)) {
      tk.entities[id] = { ...entry, platform: 'tankerkoenig' };
    }
    const op = createMockOsservaprezziStation({
      id: 'eni',
      name: 'Eni',
      brand: 'Eni',
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.799' }],
      status: { state: 'on', scheduleStatus: 'scheduled', todaySchedule: '07:00-20:00' },
    });

    hass.services = { tankerkoenig: { get_opening_times: {} } };
    (hass.callWS as Mock).mockResolvedValue({ response: {} });
    hass.entities = { ...tk.entities, ...op.entities };
    hass.states = { ...tk.states, ...op.states };
    hass.devices = { ...tk.devices, ...op.devices };
    element.hass = hass;
    element.setConfig({
      type: 'custom:tankerkoenig-card',
      stations: [tk.device_id, op.device_id],
      show_price_changes: true,
    });
    await element.updateComplete;

    const calls = (hass.callWS as Mock).mock.calls.map((c) => c[0]);
    const openingCall = calls.find((c) => c.service === 'get_opening_times');
    expect(openingCall?.target?.entity_id).toEqual(['binary_sensor.aral_status']);

    const historyCall = calls.find((c) => c.type === 'history/history_during_period');
    expect(historyCall?.entity_ids).toEqual(['sensor.aral_e5']);
  });

  it('excludes Osservaprezzi Hub from getStubConfig and getEntitySuggestion while supporting station devices', () => {
    const op = createMockOsservaprezziStation({
      id: 'eni',
      name: 'Eni',
      brand: 'Eni',
      fuels: [{ key: 'benzina_self', name: 'Benzina', mode: 'self', price: '1.799' }],
    });

    const hubDeviceId = 'device-op-hub';
    hass.devices = {
      [hubDeviceId]: {
        id: hubDeviceId,
        name: 'Osservaprezzi Carburanti',
        identifiers: [['osservaprezzi_carburanti', 'hub']],
      },
      ...op.devices,
    };
    hass.entities = {
      'sensor.osservaprezzi_carburanti_piu_economico_benzina': {
        entity_id: 'sensor.osservaprezzi_carburanti_piu_economico_benzina',
        device_id: hubDeviceId,
        platform: 'osservaprezzi_carburanti',
      },
      ...op.entities,
    };
    hass.states = {
      'sensor.osservaprezzi_carburanti_piu_economico_benzina': {
        entity_id: 'sensor.osservaprezzi_carburanti_piu_economico_benzina',
        state: '1.750',
        attributes: { stations_compared: 1 },
        last_changed: '2026-06-08T08:00:00Z',
        last_updated: '2026-06-08T08:00:00Z',
      },
      ...op.states,
    };

    expect(TankerkoenigCardClass.getStubConfig(hass)).toEqual({
      title: 'Osservaprezzi Carburanti',
      stations: [op.device_id],
    });
    expect(
      TankerkoenigCardClass.getEntitySuggestion(hass, 'sensor.osservaprezzi_carburanti_piu_economico_benzina'),
    ).toBeNull();
    expect(TankerkoenigCardClass.getEntitySuggestion(hass, 'sensor.eni_benzina_self')?.config).toEqual({
      type: 'custom:tankerkoenig-card',
      title: 'Osservaprezzi Carburanti',
      stations: [op.device_id],
    });
  });

  it('resolves Italian gas station brands to bundled PNG logo files', () => {
    const LOGO_BASE_URL =
      'https://raw.githubusercontent.com/timmaurice/lovelace-tankerkoenig-card/main/src/gasstation_logos/';
    const italianBrands = [
      'Eni',
      'Agip',
      'Enilive',
      'Q8',
      'Q8 Easy',
      'Kuwait Petroleum',
      'IP',
      'IP Matic',
      'Italiana Petroli',
      'Tamoil',
      'Repsol',
      'Conad',
      'Coop',
      'Enercoop',
      'Beyfin',
      'TotalErg',
    ];
    const bundledLogos = Object.keys(import.meta.glob('../src/gasstation_logos/*.png')).map((path) =>
      path.slice(path.lastIndexOf('/') + 1),
    );
    for (const brand of italianBrands) {
      const file = utils.getLogoUrl(brand).slice(LOGO_BASE_URL.length);
      expect(bundledLogos, `${brand} -> ${file}`).toContain(file);
    }
  });
});
