# OSM live

Explore current OpenStreetMap data in WebGPU. The map opens on Stary Rynek
in Poznań. The other presets show Warsaw centre, Gdańsk Main Town, the
village of Lanckorona and the canals of Amsterdam.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
([ODbL](https://opendatacommons.org/licenses/odbl/1-0/)).
[Overpass API](https://overpass-api.de/) supplies the map data.
[Nominatim](https://nominatim.org/) looks up submitted place names.

## Open the example

Use a secure static origin and a browser with WebGPU enabled. Serve this
directory at `/osm-live/` alongside the existing `viewer/` and `poznan/`
directories. The import map expects `engine`, `osm`, `city`, `kit` and
`buildings-pl` under `/node_modules/@map3d/`, including the engine's
distributed WASM and the Polish pack's JSON files. If using a staged
examples site, include this directory in the copy. The example uses native
ES modules and a module worker and has no build step.

- Submit a place name or paste decimal latitude and longitude, for example
  `52.4128, 16.9037`. Coordinates, presets and links work without a geocoder.
- Try [a coordinate fragment](./#52.4128,16.9037) or
  [a query](./?lat=52.4128&lon=16.9037). The fragment follows the view.
  The link button copies the centre, projection origin when needed, camera
  and lighting. Opening the link loads the available map at that time.
- Drag to orbit. Shift-drag or right-drag to pan. Scroll to zoom.
  On touch screens, drag with two fingers to pan and pinch to zoom.
  With the map focused, use the arrows and `+` or `-`. The compass faces north.
- Choose a season, local solar hour and weather. These are scene controls.
- Click a building for its OSM link and main tags. A mapped part can also
  show its parent's link and inherited tags. Click open ground or press
  Escape to close the panel. Picking uses the footprint, holes and vertical
  extent of the displayed building, so sloping roofs are approximate.

## Live data and service limits

The status shows tile count and the age of the oldest displayed Overpass
snapshot. If the source supplied no timestamp, the download time is used.
**Refresh** requests fresh answers for the current view, bypassing both
caches. A failed refresh leaves the previous geometry in place.

One Overpass job runs at a time. Movement settles for 350 ms before loading.
Network requests start at least 1.2 seconds apart. HTTP 429 or 504 starts
a visible cooldown of at least 15 seconds, respecting `Retry-After` when
available. There is one automatic retry. A second failure pauses network
loading until Refresh, which also respects the cooldown.

The Cache API keeps up to 32 successful answers keyed by endpoint and query.
A hit is fresh for one hour. With the page open, saved tiles can still be
read offline, even if stale. Private browsing or storage limits can disable
the cache. The application itself needs to be served to start.

Use `?api=` for a different Overpass interpreter and `?geocoder=` for a
Nominatim-compatible search URL. For example, `?api=/map&geocoder=/search`
uses two same-origin routes. Remote services need CORS. A map request sends
the tile area and centre. A name search sends the submitted text only,
with no autocomplete. Requests omit credentials and use
`referrerPolicy: 'no-referrer'`. Avoid entering confidential locations.

Name searches are limited to one per second in this view and recent hits
are reused in memory. Review the [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/)
and [Overpass public instance guidance](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html)
before hosting. Public Nominatim requires application identification and
limits traffic across the application. Browsers such as Chromium can
discard a script's User-Agent. Configure an identifying, rate-limited proxy
or your own geocoder in that case. Use your own capacity for heavier use.

## Building the view

The ground is **level**. The single `height(x, y)` sampler in [tiles.js](tiles.js)
supplies ground, building bases, trees and camera targets. Bridge decks use
estimated ramps. Tunnel geometry stays hidden.

A shared metric projection covers a moving window of one to four 400 m
tiles. Each query includes a 100 m margin and asks for whole geometry with
`out geom`. The worker merges answers by OSM type and ID, resolves building
parts with `osmToCity` evidence mode, then cuts surfaces on matching ground
grids. Trees and entire building groups have one owner under a half-open
boundary rule. The grid recentres after an 8 km pan.
Within half a degree of either pole, a local polar projection approximates
distance along meridians. A tile containing a pole spans all longitudes.

The same query checks whether the tile centre lies in a Polish OSM area.
Where building evidence permits, the worker applies `@map3d/buildings-pl`.
Other buildings use the plain city style. Classification, materials and
missing heights are visual estimates. Country selection is approximate
near borders. Overpass instances without Polish area data use the plain
style. Incomplete mapping and large features without nearby nodes can
leave gaps. At wide or grazing angles the edge of the loaded map can show.

The worker measures packed geometry before upload. Changed neighbours
commit together through `replaceTiles`. Old tiles are removed as they leave
the window. The view reserves half of a 256 MiB tile buffer budget for
replacements and limits the scene to 12 million logical corners. Individual
responses over 10 MiB or 12,000 elements, and surveys that exceed geometry
limits, show a density warning. Browser overhead, shared assets and driver
allocations use additional memory.

From the repository root, `node tests/osm-live.mjs` exercises the stream's
building blocks on synthetic data. `node tests/osm.mjs` checks the OSM
adapter. Neither command needs network access.
