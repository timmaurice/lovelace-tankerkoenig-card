# Tankerkoenig Card

[![Marketplace / HACS](https://img.shields.io/badge/Marketplace%20%2F%20HACS-Default-41BDF5.svg?style=flat-square)](https://hacs.xyz/docs/marketplace/)
![GitHub release (latest by date)](https://img.shields.io/github/v/release/timmaurice/lovelace-tankerkoenig-card?style=flat-square)
[![GH-downloads](https://img.shields.io/github/downloads/timmaurice/lovelace-tankerkoenig-card/total?style=flat-square)](https://github.com/timmaurice/lovelace-tankerkoenig-card/releases)
[![GH-last-commit](https://img.shields.io/github/last-commit/timmaurice/lovelace-tankerkoenig-card.svg?style=flat-square)](https://github.com/timmaurice/lovelace-tankerkoenig-card/commits/master)
[![GH-code-size](https://img.shields.io/github/languages/code-size/timmaurice/lovelace-tankerkoenig-card.svg?style=flat-square)](https://github.com/timmaurice/lovelace-tankerkoenig-card)
![GitHub](https://img.shields.io/github/license/timmaurice/lovelace-tankerkoenig-card?style=flat-square)

A custom Lovelace card for Home Assistant to display fuel prices from [Tankerkönig](https://www.tankerkoenig.de/) and Italian [Osservaprezzi Carburanti](https://github.com/casungo/osservaprezzi-carburanti-ha) sensors.

<img src="https://raw.githubusercontent.com/timmaurice/lovelace-tankerkoenig-card/main/image.png" alt="Card Screenshot" width="500" />

## Features

- Displays prices for multiple fuel stations from the [Tankerkönig integration](https://www.home-assistant.io/integrations/tankerkoenig/) and the [Osservaprezzi Carburanti integration](https://github.com/casungo/osservaprezzi-carburanti-ha) (including mixed cards).
- Automatic fuel discovery for Osservaprezzi (`benzina_self`, `gasolio_self`, `gpl_served`, `metano_served`, `hvolution_self`, etc.), defaulting to `Self` fuels plus served-only fuels without duplicates.
- Native Osservaprezzi support for MIMIT `last_update`, `price_direction` indicators, `price_is_stale` warnings, GPS coordinates from `location` sensors, and opening status from `open_closed` / `next_change` sensors.
- Sort stations by price for a specific fuel type.
- Show only the X cheapest stations based on a selected fuel type.
- Show/hide station address (with clickable maps navigation link) and last updated timestamp.
- Customize the order of displayed fuel types.
- Show indicators for price increases or decreases.
- Hide stations that are currently closed.
- Fully customizable through the visual editor.
- Easy station selection using the visual editor.
- Intuitively reorder selected stations with visual drag-and-drop in the Customize tab.
- Overwrite default logos with custom image URLs.

## Localization

The editor is available in the following languages:

- English
- German
- Italian
- Ukrainian

<details>
<summary>Contributing Translations</summary>

If you would like to contribute a new translation:

1.  Fork the repository on GitHub.
2.  In the `src/translation` directory, copy `en.json` and rename it to your language code (e.g., `fr.json` for French).
3.  Translate all the values in the new file.
4.  Submit a pull request with your changes.

</details>

<!-- ha-marketplace:exclude-start -->

## Installation

### Marketplace or HACS (Recommended)

This card is in the default catalog. From Home Assistant 2026.11, find it under **Settings** → **Marketplace**; on earlier versions, in the [Home Assistant Community Store (HACS)](https://hacs.xyz/). The button opens it in whichever of the two your Home Assistant has:

<a href="https://my.home-assistant.io/redirect/hacs_repository/?owner=timmaurice&repository=lovelace-tankerkoenig-card&category=plugin" target="_blank" rel="noreferrer noopener"><img src="https://my.home-assistant.io/badges/hacs_repository.svg" alt="Open this repository in the Marketplace or HACS of your Home Assistant instance." /></a>

<details>
<summary>Manual Installation</summary>

1.  Download the `tankerkoenig-card.js` file from the latest release.
2.  Place it in your `config/www` directory.
3.  Add the resource reference to your Lovelace configuration under `Settings` -> `Dashboards` -> `...` -> `Resources`.
    - URL: `/local/tankerkoenig-card.js`
    - Resource Type: `JavaScript Module`

You can now add the card to your dashboard.

</details>

<!-- ha-marketplace:exclude-end -->

## Available Gas Station Logos

The card automatically displays logos for many gas station brands. The logo is determined by the `brand` attribute of your sensor.

Some of the supported brands include:

- Access
- Agip eni _(incl. Agip, Eni, Enilive)_
- Allguth
- Aral _(incl. Jantzon)_
- Avia _(incl. Xpress)_
- BayWa
- Bell Oil
- Beyfin
- BFT
- Calpam
- citi oil
- Classic
- Conad
- Coop _(incl. Enercoop)_
- E-Center
- ED
- Edeka
- ELAN
- Esso
- Feneberg
- Flaeming Tank
- Globus
- Greenline
- Grüne
- Gulf
- HEM
- Hessol
- Hornbach
- Hoyer
- IP _(incl. IP Matic, Italiana Petroli, API-IP)_
- Jet
- Joiss
- K+K Klaas & Kock
- Minera / Minera Automatenstation
- MOL
- Mr.Wash
- MTB
- Mundorf Tank
- Nordoel
- OIL!
- Oktan
- OMV
- ORLEN / ORLEN Express
- PIN _(incl. Service-Station)_
- Q1 _(incl. Automaten-Tankstelle)_
- Q8 _(incl. Q8 Easy, Kuwait Petroleum)_
- Raiffeisen
- RAN
- RATIO
- Repsol
- Roth Energie
- SB-Tank
- Schillhorn
- Schindele
- SCORE
- Shell
- Spreves
- Sprint
- Star
- SVG
- Tamoil
- Team
- TinQ
- Trigema
- Total _(incl. TotalErg)_
- TotalEnergies _(incl. Autohof, Truckstop)_
- V-Markt
- Westfalen

If a logo for a specific brand is missing, the card will show a generic fallback logo. You can check the `src/gasstation_logos` directory for a full list of available logos.

If you are missing a logo, please open an [issue](https://github.com/timmaurice/lovelace-tankerkoenig-card/issues) and provide the brand name _(entity attribute)_.

## Custom Font

The prices use a digital clock-style font. It ships with the card, so there is nothing to install.

If you added `stylesheet.css` as a dashboard resource for an earlier version, you can remove that resource under `Settings` -> `Dashboards` -> `⋮` (top right) -> `Resources`. Keeping it does no harm, but once a Marketplace update has replaced the card's folder the file is gone and the resource points nowhere.

## Configuration

| Name                        | Type                      | Default                                      | Description                                                                                                                                         |
| --------------------------- | ------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                      | string                    | **Required**                                 | `custom:tankerkoenig-card`                                                                                                                          |
| `title`                     | string                    | `(none)`                                     | The title of the card.                                                                                                                              |
| `stations`                  | list (string or object)   | **Required**                                 | A list of device IDs. To set a custom name or logo, use an object: `{ device: '...', name: '...', logo: '...' }`.                                   |
| `show_address`              | boolean                   | `(unset)`                                    | Deprecated. `false` still hides the whole address; use `show_street`/`show_postcode`/`show_city` instead.                                           |
| `show_street`               | boolean                   | `true`                                       | Show the street and house number of the station.                                                                                                    |
| `show_postcode`             | boolean                   | `true`                                       | Show the postcode of the station.                                                                                                                   |
| `show_city`                 | boolean                   | `true`                                       | Show the city of the station.                                                                                                                       |
| `clickable_addresses`       | boolean                   | `false`                                      | Make addresses clickable links that open in your preferred navigation / maps application.                                                           |
| `map_provider`              | 'google', 'apple', 'waze' | `'google'`                                   | Used alongside `clickable_addresses` to choose which map app opens.                                                                                 |
| `show_last_updated`         | boolean                   | `false`                                      | Show the last updated timestamp for the station.                                                                                                    |
| `show_price_changes`        | boolean                   | `false`                                      | Show an indicator for price increases or decreases.                                                                                                 |
| `fuel_types`                | list (string)             | `['diesel', 'e10', 'e5']` or auto-discovered | The order in which to display the fuel types (e.g. `e5`, `e10`, `diesel`, or Osservaprezzi keys like `benzina_self`, `gasolio_self`, `gpl_served`). |
| `hide_unavailable_stations` | boolean                   | `false`                                      | Hide stations that are currently closed. The key keeps its old name; the editor calls it "Hide Closed Stations".                                    |
| `sort_by`                   | string \| `'none'`        | `'none'`                                     | Sort stations by the price of the selected fuel type (e.g. `e5`, `benzina_self`, `gasolio_self`).                                                   |
| `show_only_cheapest`        | boolean                   | `false`                                      | Show only the cheapest station(s). Requires `sort_by` to be set to a fuel type.                                                                     |
| `show_only_cheapest_count`  | number                    | `1`                                          | The number of cheapest stations to show when `show_only_cheapest` is enabled.                                                                       |
| `show_prices_side_by_side`  | boolean                   | `false`                                      | Show prices side by side on narrow cards where they fit beside the station name, shrunk a little if need be; otherwise they stack.                  |
| `price_bg_color`            | string                    | `var(--divider-color)`                       | The background color of the price display.                                                                                                          |
| `price_font_color`          | string                    | `var(--primary-text-color)`                  | The font color of the price display.                                                                                                                |
| `font_scale`                | number                    | `100`                                        | A percentage to scale the font size of the price and fuel type (e.g., `80` for 80%).                                                                |
| `show_24_7_badge`           | boolean                   | `true`                                       | Show 24/7 Badge for open 24/7 stations.                                                                                                             |
| `show_opening_status`       | boolean                   | `true`                                       | Show Opening Status badge (Closes soon / Opens at).                                                                                                 |

### Opening Times

The opening times come from the `tankerkoenig.get_opening_times` action when your Home Assistant provides it. The card asks for all stations at once and asks again only every six hours. Without the action it falls back to the `opening_hours`, `opening_times` or `opening_hours_status` attribute of the station's status entity. Click the badge to open a callout with the opening hours; it only opens when opening times are known.

Public holidays come from the [Holiday](https://www.home-assistant.io/integrations/holiday/) integration: when it is set up, the card finds its calendar on its own and uses a station's holiday hours ("Sonntag, Feiertag") or leaves out the hours that skip holidays ("außer Feiertag"). The calendar is the one for your own state, which is also the station's for stations nearby.

### Station Object Parameters

| Name     | Type   | Required     | Description                                          |
| -------- | ------ | ------------ | ---------------------------------------------------- |
| `device` | string | **Required** | The device ID of the Tankerkönig station.            |
| `name`   | string | `(none)`     | A custom name to overwrite the default station name. |
| `logo`   | string | `(none)`     | A URL to a custom logo for the station.              |

### Examples

```yaml
type: custom:tankerkoenig-card
title: Fuel Prices
show_street: true
show_postcode: true
show_city: true
show_last_updated: true
show_price_changes: true
show_24_7_badge: true
show_opening_status: true
sort_by: e10
show_only_cheapest: true
show_only_cheapest_count: 3
fuel_types:
  - e10
  - e5
  - diesel
stations:
  # Station with default logo
  - 2bf48bbf7b0c6a5d40ac7c0dfa2c4178
  # Station with custom logo
  - device: 99a4943a53c159a2995573795447463d
    logo: /local/my-custom-logo.png
  # Station with custom name
  - device: 99a4943a53c159a2995573795447463d
    name: My Favorite Station
```

#### Osservaprezzi Carburanti (Italy)

```yaml
type: custom:tankerkoenig-card
title: Prezzi Carburanti
show_last_updated: true
show_price_changes: true
clickable_addresses: true
sort_by: benzina_self
fuel_types:
  - benzina_self
  - gasolio_self
  - gpl_served
  - metano_served
stations:
  - <osservaprezzi_device_id_1>
  - device: <osservaprezzi_device_id_2>
    name: Eni Via Roma
```

<!-- ha-marketplace:exclude-start -->

## Development

<details>
<summary>To contribute to the development, you'll need to set up a build environment.</summary>

1.  **Clone the repository:**

    ```bash
    git clone https://github.com/timmaurice/lovelace-tankerkoenig-card.git
    cd lovelace-tankerkoenig-card
    ```

2.  **Install dependencies:**

    ```bash
    npm install
    ```

3.  **Start the development server:**
    This command will build for changes in the `src` directory and rebuild the card.

    ```bash
    npm run build
    ```

4.  In your Home Assistant instance, you will need to configure Lovelace to use the local development version of the card from `dist/tankerkoenig-card.js`.

### Local Testing with Docker

To test your compiled card locally without modifying your production Home Assistant setup:

1. Build the card with `npm run build` or keep it auto-compiling using `npm run watch`.
2. Run `npm run docker:start` to spin up a local Home Assistant container.
3. Access Home Assistant at [http://localhost:8123](http://localhost:8123) and complete the onboarding process.
4. Navigate to **Settings** -> **Dashboards** -> **⋮** (top right) -> **Resources**.
5. Add the url `/local/tankerkoenig-card/tankerkoenig-card.js` with the Resource Type `JavaScript Module`.
6. Add the official Tankerkönig integration in Home Assistant so you have dummy sensors to test with.
7. Add the custom card in your local dashboard to verify your changes!

When you're done, you can clean up the environment by running `npm run docker:stop`. Note that your configuration will persist in the `test/ha-config` folder.

### End-to-end tests

The Playwright suite runs from a fresh clone with one command (Docker and Node required):

```bash
npm ci && npx playwright install chromium && npm run test:e2e
```

Global setup builds the card, starts the compose Home Assistant, onboards it through the API (user `admin` / `password`), registers the bundle as a Lovelace resource and adds a tiny fixture integration (`test/e2e/ha-fixture`) that provides the fuel-station devices. No Tankerkönig API key is needed. CI runs the same thing in `.github/workflows/e2e.yml`.

</details>

<!-- ha-marketplace:exclude-end -->

---

For further assistance or to [report issues](https://github.com/timmaurice/lovelace-tankerkoenig-card/issues), please visit the [GitHub repository](https://github.com/timmaurice/lovelace-tankerkoenig-card).

## ☕ Support My Work

[<img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" height="30" />](https://www.buymeacoffee.com/timmaurice)
