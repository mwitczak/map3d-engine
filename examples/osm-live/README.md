# OSM live

Explore current OpenStreetMap data in WebGPU. The map opens on Stary Rynek
in Poznań. The other presets show Warsaw centre, Gdańsk Main Town, the
village of Lanckorona, [Wang Church in Karpacz](./#50.77685,15.72410)
and the canals of Amsterdam.

The viewer guesses left-hand traffic from coarse boxes around Britain and
Ireland, Japan's main islands, Australia and New Zealand. It uses the projection
origin for the entire view. This can miss islands and cross borders. All
other places default to right-hand traffic. Explicit OSM side tags stay on
their mapped side. Polish tiles use the regional markings described below.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
([ODbL](https://opendatacommons.org/licenses/odbl/1-0/)).
[Overpass API](https://overpass-api.de/) supplies the map data.
[Nominatim](https://nominatim.org/) looks up submitted place names.

## Open the example

[Start the shared server](../../docs/getting-started.md#run-the-demos) and open
OSM live (`localhost:8080/osm-live/`).

Use a secure static origin and a browser with WebGPU enabled. Serve this
directory at `/osm-live/` alongside the existing `viewer/` and `city/`
directories. The import map expects `engine`, `osm`, `city`, `kit`,
`buildings-pl` and `roads-pl` under `/node_modules/@map3d/`, including
the engine's distributed WASM and both Polish packs' JSON files. If using a staged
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
caches. A failed Overpass refresh keeps the previous map data.

One Overpass job runs at a time. Movement settles for 350 ms before loading.
Overpass requests start at least 1.2 seconds apart. HTTP 429 or 504 starts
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

## Heights

By default the map requests [Mapzen Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/)
alongside Overpass. This discloses the XYZ tile addresses covering the view
and the projection origin to the height service. The worker reads 256 px
Terrarium PNGs at zoom 14 or lower. It interpolates across pixel centres in
the global raster, suppresses isolated peaks and smooths the 10 m grid with
a short weighted average. EU-DEM near Poznań has about 25 m source spacing.
Steps, trees and rooftops can still affect the result. Heights are relative
to the projection origin and adjusted at water. They are visual estimates.

Height requests share tiles across the window, with three in flight at most
and a separate 32-entry, one-hour browser cache. If any required height is
missing, the whole view uses level ground. **Refresh** retries both sources.
Use [level ground](./?heights=off) to disable height requests or set
`?heights=/terrain/{z}/{x}/{y}.png` for another XYZ Terrarium service.
URL-encode a template containing query parameters. Supply its own credits
when hosting. For Poland a same-origin service could serve tiles derived
from GUGiK NMT. The WCS supplies TIFF without browser CORS access. This
example includes neither a WCS client nor a proxy.

### Terrain credits

Mapzen Terrain Tiles on AWS · [Data sources and licences](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

- ArcticDEM uses DigitalGlobe, Inc. imagery, with National Science Foundation funding under awards 1043681, 1559691 and 1542736.
- Australia © Commonwealth of Australia (Geoscience Australia) 2017.
- Austria © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich.
- Canada contains information licensed under the Open Government Licence – Canada.
- Europe produced using Copernicus data and information funded by the European Union – EU-DEM layers.
- Global ETOPO1 from the U.S. National Oceanic and Atmospheric Administration, National Centers for Environmental Information, U.S. Department of Commerce. U.S. government material is not subject to copyright protection in the United States.
- Mexico from INEGI, Continental relief, 2016.
- New Zealand © 2011 Crown copyright, Land Information New Zealand and the New Zealand Government. All rights reserved.
- Norway © Kartverket.
- United Kingdom © Environment Agency copyright and/or database right 2015. All rights reserved.
- U.S. 3DEP (formerly NED), global GMTED2010 and SRTM courtesy of the U.S. Geological Survey.

## Building the view

A shared metric projection covers a moving window of one to four 400 m
tiles. Each query includes a 100 m margin and asks for whole geometry with
`out geom`. The worker merges answers by OSM type and ID, resolves building
parts with `osmToCity` evidence mode, then cuts surfaces on matching ground
grids. Trees and entire building groups have one owner under a half-open
boundary rule. The grid recentres after an 8 km pan.
With heights, surfaces share a 10 m triangulation. The camera target follows
it, and the eye rises to clear uphill terrain. Building foundations extend
below the lowest point on the walls. Bridge and tunnel ramps use estimated
clearances. Still water uses a low shore sample per outline. River levels
follow the mapped direction of flow, so missing or reversed centre lines
can leave flat reaches. Water and land meet on the same triangles.
Within half a degree of either pole, a local polar projection approximates
distance along meridians. A tile containing a pole spans all longitudes.

The same query checks whether the tile centre lies in a Polish OSM area.
Where building evidence permits, the worker applies `@map3d/buildings-pl`.
Other buildings use the plain city style. Classification, materials and
missing heights are visual estimates. Country selection is approximate
near borders. Overpass instances without Polish area data use the plain
style. Incomplete mapping and large features without nearby nodes can
leave gaps. At wide or grazing angles the edge of the loaded map can show.

Inside Poland the same query includes traffic signs, stop and give-way
nodes and bus stops. Existing way tags supply names, lane counts, turns
and cycle facilities. The worker applies compact `@map3d/roads-pl` patterns
to streets, paths and crossings. Other tiles keep generic street paint.

Ground-level posts face the relevant approach. A supported mapped sign
takes precedence over an inferred one. Examples of direct evidence are a
painted crossing, an entrance to a tagged roundabout and a signed change
of speed on the same road. Only a named side street gets a name plate.
The worker skips ambiguous directions, unsupported combinations and
obstructed positions. It checks clearance across tile edges and keeps up
to 64 posts per tile, including up to eight street names. These are visual
interpretations of the available data.

At night mapped street lamps use the shared downlights. On a street without
mapped lamps the worker estimates light-only points about 48 m apart on
urban road classes or roads tagged `lit=yes`. Each needs urban land use or
two nearby buildings. Forest, water, paths, tracks and `lit=no` are excluded.
The existing decorative poles stay in the daytime view. A small contribution
from beyond the map (0.12 lm/m²) applies only when most samples on a 3 × 3
grid per loaded tile are built up.

The worker measures packed geometry before upload. Changed neighbours
commit together through `replaceTiles`. Old tiles are removed as they leave
the window. The view reserves half of a 256 MiB tile buffer budget for
replacements and limits the scene to 12 million logical corners. The compact
phone view uses the same reserve policy with 96 MiB and six million corners.
It simplifies facades and roads and skips building light fields. Individual
responses over 10 MiB or 12,000 elements, and surveys that exceed geometry
limits, show a density warning. Browser overhead, shared assets and driver
allocations use additional memory.

For a smaller application, use the [moving tile window](../../docs/SDK.md#moving-tile-window)
in `@map3d/osm` with your own services, renderer and styles. From the repository
root, `node --test tests/osm-live.mjs tests/osm-live-heights.mjs tests/osm.mjs`
covers the stream, terrain and OSM adapter with no network access.
