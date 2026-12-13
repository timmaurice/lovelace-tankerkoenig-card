import { LitElement, TemplateResult, html, css, unsafeCSS } from 'lit';
import { property, state, query } from 'lit/decorators.js';
import { styleMap } from 'lit/directives/style-map.js';
import {
  HomeAssistant,
  LovelaceCard,
  LovelaceCardEditor,
  StationConfig,
  TankerkoenigCardConfig,
  LovelaceGridOptions,
} from './types.js';
import { classMap } from 'lit/directives/class-map.js';
import { ifDefined } from 'lit/directives/if-defined.js';
import { localize } from './localize';
import {
  fireEvent,
  formatDate,
  formatPrice,
  pricePlaceholder,
  formatTimeOfDay,
  entityProblemMessage,
  getLogoUrl,
  handleLogoError,
  resolveLogoUrl,
  parseOpeningHours,
  getOpeningStatus,
  OpeningStatusResult,
  isOpenAroundTheClock,
  formatRawOpeningTimes,
  parseRawOpeningTimes,
  OpeningRule,
  RawOpeningTime,
  cleanOpeningHoursDisplay,
  resolveEntity,
  translateDays,
  migrateShowAddress,
  fitPrices,
} from './utils';
import {
  TANKERKOENIG_PLATFORM,
  OSSERVAPREZZI_PLATFORM,
  SUPPORTED_PLATFORMS,
  StationProvider,
  FuelEntityInfo,
  normalizeFuelKey,
  extractFuelInfo,
  isOsservaprezziStatusEntity,
  isOsservaprezziLocationEntity,
  isOsservaprezziNextChangeEntity,
  isSupportedStationDevice,
  computeDefaultFuelTypes,
  formatFuelLabel,
  parseOsservaprezziAddress,
  getOpeningStatusFromNextChange,
} from './providers';
import styles from './styles/card.styles.scss';
import digitalFont from './styles/digital-font.scss';

export interface LovelaceHelpers {
  createCardElement(config: { type: string; [key: string]: unknown }): LovelaceCard;
}

interface Station {
  provider: StationProvider;
  fuels: Record<string, FuelEntityInfo>;
  name?: string;
  logo?: string;
  status?: string;
  location?: string;
  nextChange?: string;
}

type LovelaceCardConstructor = new () => LovelaceCard;

const ELEMENT_NAME = 'tankerkoenig-card';
const EDITOR_ELEMENT_NAME = `${ELEMENT_NAME}-editor`;

// The device classes Home Assistant gives a station's open/closed sensor: `opening` since
// 2026.8 (home-assistant/core#176145), `door` before. The card supports 2026.6 and later, so
// a sensor renamed away from `_status` has to be found by either.
const STATUS_DEVICE_CLASSES: ReadonlySet<unknown> = new Set(['opening', 'door']);

// Opening times hardly change, so the action is asked again only after this long.
const OPENING_TIMES_REFRESH_MS = 6 * 60 * 60 * 1000;

// Home Assistant rebuilds the editor preview on every change, so the answer is kept per set of
// status entities outside the instance and a fresh card does not ask the action again.
const openingTimesCache = new Map<string, { fetchedAt: number; times: Record<string, RawOpeningTime[]> }>();

export function clearOpeningTimesCache(): void {
  openingTimesCache.clear();
}

// Minimum name column width before side-by-side prices shrink or stack.
const NAME_COLUMN_MIN_EM = 9;

declare global {
  interface Window {
    customCards?: {
      type: string;
      name: string;
      description: string;
      documentationURL: string;
      preview?: boolean;
      getEntitySuggestion?: (hass: HomeAssistant, entityId: string) => { config: Record<string, unknown> } | null;
    }[];
    loadCardHelpers(): Promise<LovelaceHelpers>;
  }
}

export class TankerkoenigCard extends LitElement implements LovelaceCard {
  @property({ attribute: false }) public hass!: HomeAssistant;
  @query('ha-card') private _card!: LovelaceCard;
  @state() private _config!: TankerkoenigCardConfig;
  @state() private _priceChanges: Record<string, 'up' | 'down'> = {};
  @state() private _expandedStations: Set<string> = new Set();
  @state() private _openingTimes: Record<string, RawOpeningTime[]> = {};
  @state() private _holidays: ReadonlySet<string> = new Set();
  private _holidaysFetchedAt = 0;
  private _openingTimesFetchedAt = 0;
  private _openingTimesPending = false;
  private _openingTimesFor = '';
  @state() private _pricesFit: number | 'stacked' = 1;
  private _naturalPricesWidth = 0;
  private _resizeObserver?: ResizeObserver;
  private _observedCard?: Element;
  private _stationCache: Record<string, Station> | null = null;
  private _watchedEntities: Set<string> = new Set();
  // Every entity the registry lists for a configured device, whether or not it had a state
  // when the cache was built. Watching these is what lets an entity that only turns up later
  // - a station added while the dashboard is open, or an integration still starting - be
  // picked up without a page reload.
  private _candidateEntities: Set<string> = new Set();
  public setConfig(config: TankerkoenigCardConfig): void {
    if (!config || !config.stations || !Array.isArray(config.stations) || config.stations.length === 0) {
      throw new Error('You need to define at least one station entity');
    }
    this._config = migrateShowAddress(config);
    this._stationCache = null; // Invalidate cache so it recalculates on next update
    this._pricesFit = 1;
    this._naturalPricesWidth = 0;
  }

  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    // Ensure that the required Home Assistant components are loaded before creating the editor
    // by loading a core editor that uses them.
    // This is a trick to load the editor dependencies (e.g., ha-entities-picker)
    const helpers = await window.loadCardHelpers();
    const entitiesCard = await helpers.createCardElement({ type: 'entities', entities: [] });
    await (
      entitiesCard.constructor as LovelaceCardConstructor & { getConfigElement(): Promise<LovelaceCardEditor> }
    ).getConfigElement();

    await import('./editor.js');
    return document.createElement(EDITOR_ELEMENT_NAME) as LovelaceCardEditor;
  }

  /**
   * The configuration the card picker starts a new card from.
   *
   * Home Assistant calls this before `hass` is necessarily there, and with a list of entities
   * it suggests, so neither may be assumed. The result carries only what actually differs
   * from the card's own defaults: baking `show_street: true` and friends into every new card
   * wrote three lines of YAML that mean exactly nothing.
   *
   * The suggested entities rank first, but only those of the `tankerkoenig` integration: the
   * picker passes its own list, whatever the platform, and the first entity with a device
   * there (the Backup integration's, say) is no station this card can show.
   * @param hass The Home Assistant object, absent on an early call.
   * @param entities Entity ids Home Assistant suggests for the card.
   * @returns A minimal starting configuration.
   */
  public static getStubConfig(hass?: HomeAssistant, entities?: string[]): Record<string, unknown> {
    const isValidEntry = (entry: HomeAssistant['entities'][string] | undefined): entry is NonNullable<typeof entry> =>
      Boolean(
        entry?.platform &&
        SUPPORTED_PLATFORMS.has(entry.platform) &&
        entry.device_id &&
        hass &&
        isSupportedStationDevice(hass, entry.device_id),
      );

    const fromSuggestions = (entities ?? [])
      .map((entityId) => hass?.entities?.[entityId])
      .filter(isValidEntry)
      .map((entry) => ({ deviceId: entry.device_id as string, platform: entry.platform as StationProvider }));

    const fromRegistry = Object.entries(hass?.entities ?? {})
      .filter(([entityId, entry]) => entityId.startsWith('sensor.') && isValidEntry(entry))
      .map(([, entry]) => ({ deviceId: entry.device_id as string, platform: entry.platform as StationProvider }));

    const picked = [...fromSuggestions, ...fromRegistry][0];
    const title = picked?.platform === OSSERVAPREZZI_PLATFORM ? 'Osservaprezzi Carburanti' : 'Tankerkönig';

    return { title, stations: picked ? [picked.deviceId] : [] };
  }

  /**
   * The card the picker suggests for an entity (Home Assistant 2026.6+), or null.
   *
   * The card shows stations, not entities, so the suggestion is the station the entity belongs
   * to - for entities of the core `tankerkoenig` integration or `osservaprezzi_carburanti`
   * station devices (excluding the Osservaprezzi Hub).
   * @param hass The Home Assistant object.
   * @param entityId The entity the user is looking at in the picker.
   * @returns A suggestion for the entity's station, or null when the card has none to offer.
   */
  public static getEntitySuggestion(hass: HomeAssistant, entityId: string): { config: Record<string, unknown> } | null {
    const entry = hass?.entities?.[entityId];
    if (
      !entry?.platform ||
      !SUPPORTED_PLATFORMS.has(entry.platform) ||
      !entry.device_id ||
      !isSupportedStationDevice(hass, entry.device_id)
    ) {
      return null;
    }
    return { config: { type: `custom:${ELEMENT_NAME}`, ...TankerkoenigCard.getStubConfig(hass, [entityId]) } };
  }

  /**
   * The card's height in masonry rows. A constant 3 made a one-station card tower over its
   * content and clipped everything past the second station on a ten-station card, so it
   * follows the same count `getGridOptions` does.
   * @returns The row count, one for the header and one per station.
   */
  public getCardSize(): number {
    return this._stationRows() + 1;
  }

  /**
   * Sizing for the sections dashboard, which lays cards out on a twelve-column grid rather
   * than in a masonry column. Without this the card is given the default square and a
   * multi-station card is clipped.
   *
   * `rows: 'auto'` rather than a row per station plus one for the header. That count was
   * already on its second attempt - it had to learn to ask `_stationRows()` what the
   * filters leave rather than count the YAML - and a station row is not one grid row
   * anyway: whether it wraps depends on the column width, which is not knowable here.
   * Home Assistant measures the rendered card, so nothing has to be predicted.
   * `_stationRows()` stays for `getCardSize()`, which masonry needs and which has no auto.
   * @returns The grid footprint, in grid units.
   */
  public getGridOptions(): LovelaceGridOptions {
    return { columns: 'full', min_columns: 4, rows: 'auto', min_rows: 2 };
  }

  /**
   * How many station rows the card paints, never fewer than one.
   *
   * Counting `stations.length` reported the configured stations rather than the rendered
   * ones, so `show_only_cheapest` or `hide_unavailable_stations` left the card towering over
   * its content again - the very symptom the row count was introduced to cure. The sizing
   * hooks run before the first render, so this asks the selection the render uses what the
   * current hass and config will produce, rather than counting the YAML.
   * @returns The number of station rows the card will paint.
   */
  private _stationRows(): number {
    if (!this._config?.stations?.length) return 1;
    // Home Assistant may size the card before it hands it a hass. Nothing can be filtered
    // without one, so the configured count is the best guess available at that point.
    if (!this.hass) return this._config.stations.length;
    return Math.max(this._visibleStations().length, 1);
  }

  /**
   * The stations the card renders, in the order it renders them: the configured stations
   * minus the ones the filters drop, sorted by the chosen fuel price.
   *
   * Shared with the sizing hooks so the height the card reports cannot disagree with what it
   * paints.
   * @returns The station cache entries that survive the configured filters.
   */
  private _visibleStations(): [string, Station][] {
    if (!this._stationCache && this.hass) this._buildStationCache(this.hass, this._config);
    let stationEntries = Object.entries(this._stationCache || {}) as [string, Station][];

    const sortBy = this._config.sort_by;

    if (this._config.hide_unavailable_stations) {
      // Only a status that actually reads 'off' means closed. A station whose status entity
      // is gone or unavailable is not known to be closed, so hiding it would drop a station
      // the user configured on the strength of a guess.
      stationEntries = stationEntries.filter(([, station]) => {
        const status = resolveEntity(this.hass, station.status);
        return !status.stateObj || status.problem !== undefined || status.stateObj.state === 'on';
      });
    }

    const normalizedSortBy = sortBy && sortBy !== 'none' ? normalizeFuelKey(sortBy) : undefined;

    // Reading the state straight out of hass.states threw for an entity that has since
    // disappeared from the registry but is still in a stale station cache.
    const sortPrice = (station: Station): number | undefined =>
      resolveEntity(this.hass, normalizedSortBy ? station.fuels[normalizedSortBy]?.entityId : undefined, {
        numeric: true,
      }).value;

    if (normalizedSortBy) {
      stationEntries.sort(([, stationA], [, stationB]) => {
        const priceA = sortPrice(stationA);
        const priceB = sortPrice(stationB);

        if (priceA === undefined) return 1;
        if (priceB === undefined) return -1;

        return priceA - priceB;
      });
    }

    if (this._config.show_only_cheapest && normalizedSortBy) {
      const stationsWithPrice = stationEntries.filter(([, station]) => sortPrice(station) !== undefined);

      if (stationsWithPrice.length > 0) {
        // The sort is stable, so stations with the same price keep the configured order and a
        // tie no longer shows more stations than the count asks for (#42).
        stationEntries = stationsWithPrice.slice(0, this._config.show_only_cheapest_count || 1);
      }
    }

    return stationEntries;
  }

  private _buildStationCache(hass: HomeAssistant, config: TankerkoenigCardConfig): void {
    const stations: Record<string, Station> = {};
    const watchedEntities: Set<string> = new Set();

    // 1. Pre-map devices to their entity IDs to avoid O(N * M) registry looping
    const deviceToEntities: Record<string, string[]> = {};
    for (const [entityId, entityInfo] of Object.entries(hass.entities)) {
      if (entityInfo.device_id && (entityId.startsWith('sensor.') || entityId.startsWith('binary_sensor.'))) {
        if (!deviceToEntities[entityInfo.device_id]) {
          deviceToEntities[entityInfo.device_id] = [];
        }
        deviceToEntities[entityInfo.device_id].push(entityId);
      }
    }

    const candidateEntities: Set<string> = new Set();

    config.stations.forEach((station: StationConfig) => {
      const deviceId = typeof station === 'string' ? station : (station as { device: string }).device;

      const deviceEntityIds = deviceToEntities[deviceId] || [];
      deviceEntityIds.forEach((entityId) => candidateEntities.add(entityId));

      const hasOsservaprezziPlatform = deviceEntityIds.some(
        (entityId) => hass.entities[entityId]?.platform === OSSERVAPREZZI_PLATFORM,
      );

      if (!stations[deviceId]) {
        stations[deviceId] = {
          provider: hasOsservaprezziPlatform ? OSSERVAPREZZI_PLATFORM : TANKERKOENIG_PLATFORM,
          fuels: {},
        };
      }

      if (typeof station !== 'string' && (station as { logo?: string }).logo) {
        stations[deviceId].logo = (station as { logo: string }).logo;
      }

      if (typeof station !== 'string' && (station as { name?: string }).name) {
        stations[deviceId].name = (station as { name: string }).name;
      }

      deviceEntityIds.forEach((entityId) => {
        const stateObj = hass.states[entityId];
        if (!stateObj) return;

        watchedEntities.add(entityId);
        const fuelInfo = extractFuelInfo(entityId, stateObj);
        if (fuelInfo) {
          stations[deviceId].fuels[fuelInfo.fuelKey] = fuelInfo;
          if (fuelInfo.serviceMode) {
            stations[deviceId].provider = OSSERVAPREZZI_PLATFORM;
          }
          return;
        }

        if (isOsservaprezziStatusEntity(entityId, stateObj)) {
          stations[deviceId].status = entityId;
          stations[deviceId].provider = OSSERVAPREZZI_PLATFORM;
          return;
        }

        if (isOsservaprezziLocationEntity(entityId, stateObj)) {
          stations[deviceId].location = entityId;
          stations[deviceId].provider = OSSERVAPREZZI_PLATFORM;
          return;
        }

        if (isOsservaprezziNextChangeEntity(entityId, stateObj)) {
          stations[deviceId].nextChange = entityId;
          stations[deviceId].provider = OSSERVAPREZZI_PLATFORM;
          return;
        }

        if (
          (entityId.startsWith('binary_sensor.') && STATUS_DEVICE_CLASSES.has(stateObj.attributes.device_class)) ||
          entityId.endsWith('_status')
        ) {
          stations[deviceId].status = entityId;
        }
      });
    });

    this._stationCache = stations;
    this._watchedEntities = watchedEntities;
    this._candidateEntities = candidateEntities;
    // Refetch only for a different set of Tankerkönig status entities, not on every editor keystroke.
    const statusKey = Object.values(stations)
      .filter((station) => station.provider === TANKERKOENIG_PLATFORM)
      .map((station) => station.status ?? '')
      .join('|');
    if (statusKey !== this._openingTimesFor) {
      this._openingTimesFor = statusKey;
      this._openingTimesFetchedAt = 0;
    }
  }

  /**
   * Whether an entity the cache could not use has since turned up. The cache skips a registry
   * entry that has no state yet, so without this check an entity that appeared afterwards - a
   * station added while the dashboard is open, an integration still starting - stayed
   * invisible until the page was reloaded.
   *
   * Deliberately one-directional: an entity that goes away keeps its slot so the card can say
   * which one is missing, rather than quietly dropping a price the user configured.
   * @param oldHass The previous Home Assistant object.
   * @returns true when the station cache has to be rebuilt.
   */
  private _entitiesAppeared(oldHass: HomeAssistant): boolean {
    // A new registry entry can add candidates the cache has never seen at all.
    if (oldHass.entities !== this.hass.entities) return true;

    for (const entityId of this._candidateEntities) {
      if (!this._watchedEntities.has(entityId) && this.hass.states[entityId] !== undefined) {
        return true;
      }
    }
    return false;
  }

  protected shouldUpdate(changedProperties: Map<string | number | symbol, unknown>): boolean {
    if (
      changedProperties.has('_config') ||
      changedProperties.has('_expandedStations') ||
      changedProperties.has('_priceChanges') ||
      changedProperties.has('_openingTimes') ||
      changedProperties.has('_holidays') ||
      changedProperties.has('_pricesFit')
    ) {
      // Home Assistant sets the config before it sets a hass, and the cache is built out of
      // the entity registry - so without this guard the very first update threw.
      if (changedProperties.has('_config') && this.hass) {
        this._buildStationCache(this.hass, this._config);
        this._refreshOpeningTimes();
      }
      return true;
    }

    const oldHass = changedProperties.get('hass') as HomeAssistant | undefined;
    if (oldHass) {
      if (!this._stationCache) {
        this._buildStationCache(this.hass, this._config);
      }

      if (this._entitiesAppeared(oldHass)) {
        const priceEntitiesBefore = this._priceEntities().join();
        this._buildStationCache(this.hass, this._config);
        // hass.entities is replaced on any registry change in the install; only refetch when ours changed.
        if (this._priceEntities().join() !== priceEntitiesBefore) this._fetchPriceChanges();
        this._refreshOpeningTimes();
        return true;
      }

      this._refreshOpeningTimes();

      let hasChanged = false;
      for (const entityId of this._watchedEntities) {
        if (oldHass.states[entityId] !== this.hass.states[entityId]) {
          hasChanged = true;
          // Not a break: every changed price entity has to be folded in below.
          this._notePriceChange(oldHass, entityId);
        }
      }

      if (hasChanged || oldHass.language !== this.hass.language) {
        return true;
      }
    }

    return !oldHass; // First render fallback
  }

  private _handleMoreInfo(entityId: string): void {
    fireEvent(this, 'hass-more-info', { entityId });
  }

  private _toggleOpeningHours(stationId: string, event: Event): void {
    event.stopPropagation();
    const expanded = new Set<string>();
    if (!this._expandedStations.has(stationId)) {
      expanded.add(stationId);
    }
    this._expandedStations = expanded;
  }

  /**
   * Edit mode moves a card in the DOM, which disconnects and reconnects it. The document
   * listener that closes an open callout does not survive that, so the callout came back
   * open with nothing left to dismiss it. Nothing of the card is on screen while it is
   * detached, so the expansion is dropped instead of being carried across the move.
   */
  public disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('click', this._closeAllTooltips);
    this._expandedStations = new Set();
    this._resizeObserver?.disconnect();
    this._observedCard = undefined;
  }

  public connectedCallback(): void {
    super.connectedCallback();
    this._observeSize();
  }

  // Watches the ha-card: the host is inline, and a ResizeObserver never reports an inline box.
  private _observeSize(): void {
    if (typeof ResizeObserver === 'undefined' || !this._card || this._observedCard === this._card) return;
    this._resizeObserver ??= new ResizeObserver(() => this._fitPrices());
    this._resizeObserver.disconnect();
    this._resizeObserver.observe(this._card);
    this._observedCard = this._card;
  }

  protected updated(changedProperties: Map<string | number | symbol, unknown>): void {
    super.updated(changedProperties);
    // Not firstUpdated: a card attached before it has a hass renders its first update without one.
    if (changedProperties.has('hass') && !changedProperties.get('hass')) {
      this._fetchPriceChanges();
      this._refreshOpeningTimes();
    }
    if (changedProperties.has('_expandedStations')) {
      if (this._expandedStations.size > 0) {
        document.addEventListener('click', this._closeAllTooltips);
      } else {
        document.removeEventListener('click', this._closeAllTooltips);
      }
    }
    this._markOverflowingNames();
    this._observeSize();
    this._fitPrices();
  }

  // Side-by-side prices stay where they fit, shrink a little where that is enough, else stack.
  private _fitPrices(): void {
    if (!this._config?.show_prices_side_by_side) return;
    const rows = [...(this.shadowRoot?.querySelectorAll<HTMLElement>('.station') ?? [])];
    const info = rows[0]?.querySelector<HTMLElement>('.info');
    if (!info) return;

    // Only a full-size block tells its natural width.
    if (this._pricesFit === 1) {
      this._naturalPricesWidth = Math.max(
        ...rows.map((row) => row.querySelector('.prices')?.getBoundingClientRect().width ?? 0),
      );
    }

    const row = rows[0];
    const rowStyle = getComputedStyle(row);
    const logoWidth = row.querySelector('.logo-container')?.getBoundingClientRect().width ?? 0;
    const gaps = (logoWidth ? 2 : 1) * (parseFloat(rowStyle.columnGap) || 0);
    const available =
      row.clientWidth -
      (parseFloat(rowStyle.paddingLeft) || 0) -
      (parseFloat(rowStyle.paddingRight) || 0) -
      logoWidth -
      gaps -
      NAME_COLUMN_MIN_EM * parseFloat(getComputedStyle(info).fontSize);

    const fit = fitPrices(available, this._naturalPricesWidth);
    if (fit !== this._pricesFit) this._pricesFit = fit;
  }

  /**
   * Marks the station names that do not fit their row.
   *
   * The marquee used to be attached to `:hover` for every name, so a name that fits scrolled
   * sideways for no reason the moment the pointer touched it. Overflow is not expressible in
   * CSS, so it has to be measured - here, after each render. A container that is resized
   * without a re-render keeps the previous verdict, which is a far smaller wart than
   * animating text that has nowhere to go.
   */
  private _markOverflowingNames(): void {
    this.shadowRoot?.querySelectorAll<HTMLElement>('.station-name').forEach((name) => {
      name.classList.toggle('can-marquee', name.scrollWidth > name.clientWidth);
    });
  }

  private _closeAllTooltips = (): void => {
    if (this._expandedStations.size > 0) {
      this._expandedStations = new Set();
    }
  };

  /**
   * Folds one observed state change into the price indicators.
   *
   * Once the card is running it already holds both the previous and the current state, which
   * is exactly what the direction arrow needs - so there is no reason to ask the recorder for
   * another 24 hours of history, which is what every observed change used to trigger.
   * @param oldHass The previous Home Assistant object.
   * @param entityId The entity whose state changed.
   */
  private _notePriceChange(oldHass: HomeAssistant, entityId: string): void {
    if (!this._config?.show_price_changes) return;

    const previous = resolveEntity(oldHass, entityId, { numeric: true }).value;
    const current = resolveEntity(this.hass, entityId, { numeric: true }).value;
    // A price that went unavailable and came back says nothing about a direction, so the
    // previous verdict is left standing rather than being cleared at random.
    if (previous === undefined || current === undefined || previous === current) return;

    this._priceChanges = { ...this._priceChanges, [entityId]: current > previous ? 'up' : 'down' };
  }

  private _priceEntities(provider?: StationProvider): string[] {
    return Object.values(this._stationCache || {})
      .filter((station) => !provider || station.provider === provider)
      .flatMap((station) => Object.values(station.fuels).map((fuel) => fuel.entityId));
  }

  private _refreshOpeningTimes(): void {
    if (Date.now() - this._openingTimesFetchedAt >= OPENING_TIMES_REFRESH_MS) {
      void this._fetchOpeningTimes();
    }
    if (Date.now() - this._holidaysFetchedAt >= OPENING_TIMES_REFRESH_MS) {
      void this._fetchHolidays();
    }
  }

  // The public holidays of the next week from the Holiday integration's calendar, which is set
  // up for the user's own country and state. Without one, holidays are not told apart.
  private async _fetchHolidays(): Promise<void> {
    const calendar = Object.values(this.hass?.entities ?? {}).find(
      (entity) => entity.platform === 'holiday' && entity.entity_id.startsWith('calendar.'),
    )?.entity_id;
    if (!calendar) return;

    this._holidaysFetchedAt = Date.now();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 8);
    try {
      const result = await this.hass.callWS<{ response?: Record<string, { events?: { start: string }[] }> }>({
        type: 'call_service',
        domain: 'calendar',
        service: 'get_events',
        target: { entity_id: calendar },
        service_data: { start_date_time: start.toISOString(), end_date_time: end.toISOString() },
        return_response: true,
      });
      // All-day events start with their date, YYYY-MM-DD.
      this._holidays = new Set((result?.response?.[calendar]?.events ?? []).map((event) => event.start.slice(0, 10)));
    } catch (error) {
      console.warn('tankerkoenig-card: could not load holidays', error);
    }
  }

  // Without the action the card falls back to the status entity's attributes.
  private async _fetchOpeningTimes(): Promise<void> {
    if (this._openingTimesPending || !this._config || !this.hass?.services?.tankerkoenig?.get_opening_times) return;

    if (!this._stationCache) this._buildStationCache(this.hass, this._config);
    const statusEntities = Object.values(this._stationCache || {})
      .filter((station) => station.provider === TANKERKOENIG_PLATFORM)
      .map((station) => station.status)
      .filter((id): id is string => !!id);
    if (statusEntities.length === 0) return;

    const cacheKey = [...statusEntities].sort().join('|');
    const cached = openingTimesCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < OPENING_TIMES_REFRESH_MS) {
      this._openingTimesFetchedAt = cached.fetchedAt;
      this._openingTimes = cached.times;
      return;
    }

    this._openingTimesPending = true;
    this._openingTimesFetchedAt = Date.now();
    try {
      const result = await this.hass.callWS<{ response?: Record<string, { opening_times?: RawOpeningTime[] }> }>({
        type: 'call_service',
        domain: 'tankerkoenig',
        service: 'get_opening_times',
        target: { entity_id: statusEntities },
        return_response: true,
      });
      const openingTimes: Record<string, RawOpeningTime[]> = {};
      for (const [entityId, data] of Object.entries(result?.response ?? {})) {
        if (Array.isArray(data?.opening_times)) openingTimes[entityId] = data.opening_times;
      }
      openingTimesCache.set(cacheKey, { fetchedAt: this._openingTimesFetchedAt, times: openingTimes });
      this._openingTimes = openingTimes;
    } catch (error) {
      // Retried at the next refresh, not on every price update.
      console.warn('tankerkoenig-card: could not load opening times', error);
    } finally {
      this._openingTimesPending = false;
    }
  }

  private async _fetchPriceChanges(): Promise<void> {
    if (!this._config || !this._config.show_price_changes) return;

    if (!this._stationCache) this._buildStationCache(this.hass, this._config);
    const priceEntities = this._priceEntities(TANKERKOENIG_PLATFORM);

    const endTime = new Date();
    const startTime = new Date(endTime.getTime() - 24 * 60 * 60 * 1000); // 24 hours ago

    if (priceEntities.length === 0) return;

    let history: Record<string, { s: string; lu: number }[]>;
    try {
      history = await this.hass.callWS<Record<string, { s: string; lu: number }[]>>({
        type: 'history/history_during_period',
        start_time: startTime.toISOString(),
        end_time: endTime.toISOString(),
        entity_ids: priceEntities,
        minimal_response: true,
        no_attributes: true,
        significant_changes_only: false,
      });
    } catch (error) {
      // An install without the recorder, or one where the call simply fails, rejected here
      // and the unhandled rejection surfaced in the console on every state change. The
      // indicators are a nicety - the card renders perfectly well without them.
      console.warn('tankerkoenig-card: could not load price history', error);
      return;
    }

    const newPriceChanges: Record<string, 'up' | 'down'> = {};
    for (const entityId of priceEntities) {
      // Filter out null, 'unknown', or 'unavailable' states from history.
      const entityHistory = history?.[entityId];
      const validHistory = Array.isArray(entityHistory)
        ? entityHistory.filter(
            (entry) => entry && entry.s !== null && entry.s !== 'unknown' && !isNaN(parseFloat(entry.s)),
          )
        : [];

      if (validHistory && validHistory.length > 1) {
        // The history is returned in chronological order. The last item is the most recent.
        const lastStateStr = validHistory[validHistory.length - 1].s;
        const previousStateStr = validHistory[validHistory.length - 2].s;

        const lastState = parseFloat(lastStateStr);
        const previousState = parseFloat(previousStateStr);

        if (!isNaN(lastState) && !isNaN(previousState)) {
          if (lastState > previousState) newPriceChanges[entityId] = 'up';
          else if (lastState < previousState) newPriceChanges[entityId] = 'down';
        }
      }
    }
    this._priceChanges = newPriceChanges;
  }

  protected render(): TemplateResult {
    if (!this._config || !this.hass) {
      return html``;
    }

    const stationEntries = this._visibleStations();
    const fuelTypesToRender = this._config.fuel_types
      ? this._config.fuel_types.map(normalizeFuelKey)
      : computeDefaultFuelTypes(Object.values(this._stationCache || {}));

    return html`
      <ha-card .header=${this._config.title}>
        <div class="card-content">
          ${stationEntries.map(([stationId, station]) => {
            // The station's attributes - name, address, brand - are read off whichever of its
            // entities is still there. Taking the first configured one on faith crashed the
            // render the moment that entity disappeared while the cache was stale.
            const primary = [
              ...Object.values(station.fuels).map((fuel) => fuel.entityId),
              station.location,
              station.status,
            ]
              .map((entityId) => resolveEntity(this.hass, entityId))
              .find((resolved) => resolved.stateObj !== undefined);

            if (!primary?.stateObj) {
              return html`
                <div class="warning">
                  ${localize(this.hass, 'component.tankerkoenig-card.card.station_not_found', {
                    station: stationId,
                  })}
                </div>
              `;
            }

            // Tri-state on purpose: undefined means "we do not know", which is not the same
            // as closed. A missing or unavailable status entity used to render a grey
            // "Geschlossen" badge, telling the user something the card had never been told.
            const status = resolveEntity(this.hass, station.status);
            const isOpen = station.status && !status.problem ? status.stateObj?.state === 'on' : undefined;
            const stateObj = primary.stateObj;
            const attributes = stateObj.attributes;
            const locationAttrs = resolveEntity(this.hass, station.location).stateObj?.attributes;
            const stationBrand =
              (attributes.brand as string) ||
              (attributes.station_brand as string) ||
              (locationAttrs?.station_brand as string) ||
              '';
            const device = this.hass.devices[stationId];

            // The last resort is the entity's own name, composed by Home Assistant's formatter
            // like its own cards do. `friendly_name` is what the server pre-joined, which
            // ignores the naming the frontend applies; it stays as the fallback for a hass
            // without the formatter (before 2026.4) and for a formatter that returns nothing.
            const stationName =
              station.name ||
              device?.name_by_user ||
              device?.name ||
              attributes.station_name ||
              this.hass.formatEntityName?.(stateObj, [{ type: 'device' }, { type: 'entity' }]) ||
              attributes.friendly_name;

            const statusEntity = status.stateObj ?? null;
            const nextChangeResolved = resolveEntity(this.hass, station.nextChange);
            const nextChangeObj = nextChangeResolved.problem ? undefined : nextChangeResolved.stateObj;
            const twentyFourSevenAttr =
              statusEntity?.attributes?.twenty_four_seven || statusEntity?.attributes?.twenty_four_seven_status;
            const wholeDayAttr = statusEntity?.attributes?.whole_day;
            const todayScheduleStatus = statusEntity?.attributes?.today_schedule_status;
            const todaySchedule = statusEntity?.attributes?.today_schedule;
            const openingTimesFromAction = station.status ? this._openingTimes[station.status] : undefined;
            const openingHoursAttr =
              (openingTimesFromAction?.length ? openingTimesFromAction : undefined) ||
              statusEntity?.attributes?.opening_hours ||
              statusEntity?.attributes?.opening_times ||
              statusEntity?.attributes?.opening_hours_status;

            let openingHours = '';
            let rules: OpeningRule[] = [];

            if (Array.isArray(openingHoursAttr)) {
              openingHours = formatRawOpeningTimes(openingHoursAttr);
              rules = parseRawOpeningTimes(openingHoursAttr);
            } else if (typeof openingHoursAttr === 'string') {
              openingHours = cleanOpeningHoursDisplay(openingHoursAttr);
              rules = parseOpeningHours(openingHoursAttr);
            } else if (
              todayScheduleStatus === 'scheduled' &&
              typeof todaySchedule === 'string' &&
              todaySchedule.trim()
            ) {
              const todayLabel = localize(this.hass, 'component.tankerkoenig-card.card.today');
              const capitalizedToday = todayLabel.charAt(0).toUpperCase() + todayLabel.slice(1);
              openingHours = `${capitalizedToday}: ${todaySchedule.trim()}`;
            }

            // Home Assistant publishes a station that never closes as a Mo-So 00:00-23:59:59
            // opening time. `whole_day` is still honoured for integrations that sent it.
            const is247 =
              twentyFourSevenAttr === true ||
              wholeDayAttr === true ||
              todayScheduleStatus === 'always_open' ||
              todaySchedule === '24/7' ||
              nextChangeObj?.attributes?.change_type === 'always_open' ||
              (typeof openingHoursAttr === 'string' && /24\/7|24h/i.test(openingHoursAttr)) ||
              isOpenAroundTheClock(rules);

            let badgeHtml: TemplateResult | string = '';
            const show247Badge = this._config.show_24_7_badge !== false;
            const showOpeningStatus = this._config.show_opening_status !== false;

            const clickHandler = openingHours ? (e: Event) => this._toggleOpeningHours(stationId, e) : undefined;
            const badgeTitle = openingHours
              ? localize(this.hass, 'component.tankerkoenig-card.card.click_for_hours')
              : '';

            const handleBadgeKeydown = openingHours
              ? (e: KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this._toggleOpeningHours(stationId, e);
                  }
                }
              : undefined;

            let badgeText = '';
            let badgeClass = '';

            if (is247) {
              if (show247Badge) {
                badgeClass = 'badge-247';
                badgeText = localize(this.hass, 'component.tankerkoenig-card.card.twenty_four_seven_badge');
              }
            } else if (isOpen === undefined && showOpeningStatus) {
              // Osservaprezzi stations without MIMIT opening hours do not expose a binary sensor at all.
              // Only show "Status unknown" when a status sensor is expected/present or for Tankerkönig.
              if (station.provider !== OSSERVAPREZZI_PLATFORM || Boolean(station.status)) {
                // Nothing told the card whether this station is open. Saying so is the only
                // honest option; the alternative was a confident "closed".
                badgeClass = 'badge-unknown';
                badgeText = localize(this.hass, 'component.tankerkoenig-card.card.status_unknown');
              }
            } else if (showOpeningStatus) {
              let openingStatus: OpeningStatusResult | undefined;
              if (station.provider === OSSERVAPREZZI_PLATFORM && nextChangeObj) {
                openingStatus = getOpeningStatusFromNextChange(nextChangeObj, isOpen, new Date());
              } else if (openingHours && rules.length > 0) {
                openingStatus = getOpeningStatus(rules, isOpen === true, new Date(), this._holidays);
              }

              if (openingStatus) {
                // A time is only ever rendered when the parser actually found one. Without this
                // guard an open station whose current time falls outside every parsed range was
                // labelled "Schliesst um " with a blank where the time should be.
                const time =
                  openingStatus.timeMinutes === undefined ? '' : formatTimeOfDay(openingStatus.timeMinutes, this.hass);

                if (openingStatus.status === 'closing_soon') {
                  badgeClass = 'badge-closing-soon';
                  badgeText = localize(this.hass, 'component.tankerkoenig-card.card.closes_soon');
                } else if (openingStatus.status === 'open') {
                  badgeClass = 'badge-open';
                  badgeText = time
                    ? localize(this.hass, 'component.tankerkoenig-card.card.closes_at', { time })
                    : localize(this.hass, 'component.tankerkoenig-card.card.open');
                } else if (openingStatus.status === 'opening_soon' && time) {
                  badgeClass = 'badge-closed';
                  if (openingStatus.dayLabel === 'today') {
                    badgeText = localize(this.hass, 'component.tankerkoenig-card.card.opens_at', { time });
                  } else if (openingStatus.dayLabel === 'tomorrow') {
                    badgeText = localize(this.hass, 'component.tankerkoenig-card.card.opens_tomorrow_at', { time });
                  } else if (openingStatus.dayLabel) {
                    const dayName = localize(
                      this.hass,
                      `component.tankerkoenig-card.card.day_${openingStatus.dayLabel}`,
                    );
                    badgeText = localize(this.hass, 'component.tankerkoenig-card.card.opens_day_at', {
                      day: dayName,
                      time,
                    });
                  } else {
                    badgeText = localize(this.hass, 'component.tankerkoenig-card.card.closed');
                  }
                } else {
                  badgeClass = isOpen ? 'badge-open' : 'badge-closed';
                  badgeText = isOpen
                    ? localize(this.hass, 'component.tankerkoenig-card.card.open')
                    : localize(this.hass, 'component.tankerkoenig-card.card.closed');
                }
              } else {
                badgeClass = isOpen ? 'badge-open' : 'badge-closed';
                badgeText = isOpen
                  ? localize(this.hass, 'component.tankerkoenig-card.card.open')
                  : localize(this.hass, 'component.tankerkoenig-card.card.closed');
              }
            }

            if (badgeText) {
              // Only a badge that actually opens the opening-hours callout is a button. The
              // rest is a plain label: giving it role="none" and a tabindex stripped its text
              // from the accessibility tree for no gain.
              const isBadgeButton = Boolean(openingHours);
              badgeHtml = html`<span
                class="badge ${badgeClass}"
                @click=${clickHandler}
                @keydown=${handleBadgeKeydown}
                tabindex=${ifDefined(isBadgeButton ? '0' : undefined)}
                role=${ifDefined(isBadgeButton ? 'button' : undefined)}
                aria-expanded=${ifDefined(isBadgeButton ? String(this._expandedStations.has(stationId)) : undefined)}
                title=${badgeTitle}
                >${badgeText}</span
              >`;
            }

            // With the badge hidden the name opens the hours, or they could not be reached (#114).
            const isNameButton = Boolean(openingHours) && !badgeText;

            const capitalize = (str: string): string =>
              str ? str.toLowerCase().replace(/(?:^|\s|["'([{]|-)+\S/g, (match) => match.toUpperCase()) : '';

            const showStreet = this._config.show_street !== false;
            const showPostcode = this._config.show_postcode !== false;
            const showCity = this._config.show_city !== false;

            const hasTankerkoenigAddress =
              attributes.street !== undefined ||
              attributes.house_number !== undefined ||
              attributes.postcode !== undefined ||
              attributes.city !== undefined;

            const addressParts: string[] = [];
            if (hasTankerkoenigAddress) {
              if (showStreet) {
                const street = capitalize((attributes.street as string) || '');
                const houseNumber = attributes.house_number as string;
                const streetPart = [
                  street,
                  houseNumber && houseNumber.toLowerCase() !== 'none' ? houseNumber.trim() : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                if (streetPart) addressParts.push(streetPart);
              }

              const cityPart: string[] = [];
              // An unavailable station carries no attributes at all, and String(undefined)
              // padded to five characters printed the literal word "undefined" as a postcode.
              const postcode = attributes.postcode;
              if (showPostcode && postcode !== undefined && postcode !== null && String(postcode) !== '') {
                cityPart.push(String(postcode).padStart(5, '0'));
              }
              if (showCity) cityPart.push(capitalize((attributes.city as string) || ''));
              const cityPartStr = cityPart.filter(Boolean).join(' ');
              if (cityPartStr) addressParts.push(cityPartStr);
            } else {
              const rawAddress =
                (attributes.station_address as string | undefined) ||
                (locationAttrs?.station_address as string | undefined);
              const parsed = parseOsservaprezziAddress(
                rawAddress,
                locationAttrs?.municipality as string | undefined,
                locationAttrs?.province as string | undefined,
              );
              if (showStreet && parsed.street) {
                addressParts.push(parsed.street);
              }
              const cityPart: string[] = [];
              if (showPostcode && parsed.postcode) {
                cityPart.push(parsed.postcode);
              }
              if (showCity && parsed.city) {
                cityPart.push(parsed.city);
              }
              const cityPartStr = cityPart.filter(Boolean).join(' ');
              if (cityPartStr) addressParts.push(cityPartStr);
            }

            const address = addressParts.join(', ');
            const latitude = attributes.latitude ?? locationAttrs?.latitude;
            const longitude = attributes.longitude ?? locationAttrs?.longitude;

            let addressHtml: string | TemplateResult = address;
            if (this._config.clickable_addresses && address) {
              const fullAddressQuery = [stationName, address].filter(Boolean).join(', ');
              const fallbackQuery = latitude && longitude ? `${latitude},${longitude}` : fullAddressQuery;

              let mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fallbackQuery)}`;
              const provider = this._config.map_provider || 'google';

              if (provider === 'apple') {
                mapsUrl = `https://maps.apple.com/?q=${encodeURIComponent(fullAddressQuery)}${
                  latitude && longitude ? `&ll=${latitude},${longitude}` : ''
                }`;
              } else if (provider === 'waze') {
                mapsUrl =
                  latitude && longitude
                    ? `https://waze.com/ul?ll=${latitude},${longitude}&navigate=yes`
                    : `https://waze.com/ul?q=${encodeURIComponent(fullAddressQuery)}`;
              }

              addressHtml = html`<a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="address-link"
                >${address}</a
              >`;
            }

            let lastUpdatedTimestamp = stateObj.last_updated;
            if (station.provider === OSSERVAPREZZI_PLATFORM) {
              let newestMs = -Infinity;
              for (const fuel of Object.values(station.fuels)) {
                const fuelLastUpdate = this.hass.states[fuel.entityId]?.attributes?.last_update;
                if (typeof fuelLastUpdate === 'string') {
                  const parsedMs = Date.parse(fuelLastUpdate);
                  if (!Number.isNaN(parsedMs) && parsedMs > newestMs) {
                    newestMs = parsedMs;
                    lastUpdatedTimestamp = fuelLastUpdate;
                  }
                }
              }
            }

            return html`
              <div
                class="station ${classMap({
                  open: isOpen === true,
                  // Only a station known to be closed is greyed out. An unknown status is
                  // rendered at full contrast, because dimming it reads as "closed".
                  closed: isOpen === false,
                  unknown: isOpen === undefined,
                })}"
                role="group"
                aria-label=${stationName}
              >
                <div class="logo-container">
                  ${html`<img
                    class="logo"
                    src=${resolveLogoUrl(station.logo || getLogoUrl(stationBrand))}
                    alt=${stationBrand || stationName || ''}
                    @error=${handleLogoError}
                  />`}
                </div>
                <div class="info">
                  <div class="row-1">
                    <div class="station-name-wrapper">
                      <span
                        class="station-name"
                        @click=${isNameButton ? clickHandler : undefined}
                        @keydown=${isNameButton ? handleBadgeKeydown : undefined}
                        tabindex=${ifDefined(isNameButton ? '0' : undefined)}
                        role=${ifDefined(isNameButton ? 'button' : undefined)}
                        aria-expanded=${ifDefined(isNameButton ? String(this._expandedStations.has(stationId)) : undefined)}
                        title=${ifDefined(isNameButton ? badgeTitle : undefined)}
                        >${stationName}</span
                      >
                    </div>
                  </div>
                  ${address ? html`<div class="row-2"><span class="address">${addressHtml}</span></div>` : ''}
                  ${
                    badgeHtml || this._config.show_last_updated
                      ? html`<div class="row-3">
                          ${badgeHtml ? html`<div class="badge-container">${badgeHtml}</div>` : ''}
                          ${
                            this._config.show_last_updated
                              ? html`<span class="last-updated">${formatDate(lastUpdatedTimestamp, this.hass)}</span>`
                              : ''
                          }
                        </div>`
                      : ''
                  }
                </div>
                <div
                  class="prices ${classMap({
                    'prices-side-by-side':
                      (this._config.show_prices_side_by_side && this._pricesFit !== 'stacked') || false,
                  })}"
                  style=${styleMap(
                    typeof this._pricesFit === 'number' && this._pricesFit < 1
                      ? { '--prices-zoom': String(this._pricesFit) }
                      : {},
                  )}
                >
                  ${fuelTypesToRender.map((fuel) => {
                    const fuelInfo = station.fuels[fuel];
                    if (!fuelInfo) return '';
                    const entityId = fuelInfo.entityId;

                    // A configured price entity that cannot be read is worth saying out loud:
                    // rendering '-.--' for a sensor that no longer exists looks like a station
                    // that happens to report no price, and the user never learns why.
                    const resolved = resolveEntity(this.hass, entityId, { numeric: true });
                    if (resolved.problem === 'not_found') {
                      return html`<div class="warning price-warning">
                        ${entityProblemMessage(this.hass, resolved)}
                      </div>`;
                    }

                    const stateObj = resolved.stateObj as NonNullable<typeof resolved.stateObj>;
                    const isUnavailable = resolved.problem !== undefined;

                    const currency = stateObj.attributes.unit_of_measurement || '';
                    // Splitting the raw state on '.' threw whenever the state carried no
                    // decimal point at all, taking the whole card down with it.
                    const { main: mainPrice, superscript: superPrice } =
                      (isUnavailable ? null : formatPrice(stateObj.state, this.hass)) ?? pricePlaceholder(this.hass);

                    const containerStyle = {
                      '--local-price-bg-color': (this._config.price_bg_color as string) || 'var(--divider-color)',
                      '--local-price-font-color':
                        (this._config.price_font_color as string) || 'var(--primary-text-color)',
                    };

                    const scale = (this._config.font_scale || 100) / 100;

                    const priceStyle = {
                      'font-size': `${1.2 * scale}em`,
                    };

                    const fuelTypeStyle = {
                      'font-size': `${0.85 * scale}em`,
                    };

                    const nativeDirection = stateObj.attributes.price_direction;
                    const priceChangeIndicator =
                      this._config.show_price_changes && !isUnavailable
                        ? nativeDirection === 'up' || nativeDirection === 'down'
                          ? nativeDirection
                          : this._priceChanges[entityId] || ''
                        : '';
                    const isStale = !isUnavailable && stateObj.attributes.price_is_stale === true;
                    const fuelClass = fuel === 'e5' || fuel === 'e10' || fuel === 'diesel' ? fuel : `fuel-${fuel}`;

                    return html`<div
                      class=${classMap({
                        'price-container': true,
                        [fuelClass]: true,
                        'price-stale': isStale,
                      })}
                      style=${styleMap(containerStyle)}
                      title=${ifDefined(
                        isStale ? localize(this.hass, 'component.tankerkoenig-card.card.price_stale') : undefined,
                      )}
                      @click=${() => this._handleMoreInfo(entityId)}
                      @keydown=${(e: KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          this._handleMoreInfo(entityId);
                        }
                      }}
                      tabindex="0"
                      role="button"
                    >
                      <div class="fuel-header">
                        <span class="fuel-type" style=${styleMap(fuelTypeStyle)}
                          >${formatFuelLabel(fuel, fuelInfo, this.hass, 'card')}</span
                        >
                        ${isStale ? html`<span class="price-stale-indicator" aria-hidden="true"></span>` : ''}
                        <span
                          class="price-change-indicator ${classMap({
                            'price-up': priceChangeIndicator === 'up',
                            'price-down': priceChangeIndicator === 'down',
                          })}"
                        ></span>
                      </div>
                      <span class="price" style=${styleMap(priceStyle)}
                        >${mainPrice}<sup>${superPrice}</sup><span class="currency">${currency}</span></span
                      >
                    </div>`;
                  })}
                </div>
                <!--
                  A line of its own beneath the whole station row, not a tooltip floating over
                  the badge: an absolutely positioned callout covered the next station in the
                  list. It is a sibling of the logo, the info column and the prices rather than
                  a child of the info column, so it gets the card's width - inside .info it was
                  the card's width minus the logo, the gaps and the price column, and a
                  multi-rule hours string wrapped for no reason.
                -->
                ${
                  this._expandedStations.has(stationId) && openingHours
                    ? html`<div class="opening-hours-callout" @click=${(e: Event) => e.stopPropagation()}>
                        ${openingHours.split(/\s*•\s*/).map((line) => {
                          const match = line.match(/(.*?)(\d{1,2}:\d{2}.*)/);
                          const days = match ? match[1].replace(/:\s*$/, '').trim() : line;
                          const hours = match ? match[2].trim() : '';
                          const translatedDays = translateDays(days, this.hass);
                          return html`
                            <div class="opening-hours-line">
                              <span class="opening-hours-days">${translatedDays}</span>
                              ${hours ? html`<span class="opening-hours-time">${hours}</span>` : ''}
                            </div>
                          `;
                        })}
                      </div>`
                    : ''
                }
              </div>
            `;
          })}
        </div>
      </ha-card>
    `;
  }

  static styles = css`
    ${unsafeCSS(styles)}
  `;
}

// Registered by hand rather than through @customElement, which defines
// unconditionally: an install that collected a duplicate Lovelace resource
// loads this bundle twice, and the second define() throws during module
// evaluation - so the card would not register at all and simply vanish.
if (!customElements.get(ELEMENT_NAME)) {
  customElements.define(ELEMENT_NAME, TankerkoenigCard);
}

// The price font. A @font-face inside the card's shadow root is ignored, so it is
// declared once on the page; it used to be a stylesheet users had to add by hand.
const FONT_STYLE_ID = 'tankerkoenig-card-font';
if (!document.getElementById(FONT_STYLE_ID)) {
  const fontStyle = document.createElement('style');
  fontStyle.id = FONT_STYLE_ID;
  fontStyle.textContent = String(digitalFont);
  document.head.append(fontStyle);
}

if (typeof window !== 'undefined') {
  window.customCards = window.customCards || [];
  if (!window.customCards.some((card) => card.type === ELEMENT_NAME)) {
    window.customCards.push({
      type: ELEMENT_NAME,
      name: 'Tankerkönig Card',
      description: 'A Lovelace card to display fuel prices from Tankerkönig and Osservaprezzi Carburanti sensors.',
      documentationURL: 'https://github.com/timmaurice/lovelace-tankerkoenig-card',
      preview: true,
      getEntitySuggestion: (hass: HomeAssistant, entityId: string) =>
        TankerkoenigCard.getEntitySuggestion(hass, entityId),
    });
  }
}
