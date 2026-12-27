# Geographic calibration, December 2026

The two count tables are derived from © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
via [Overpass](https://overpass-api.de/). The data are available under the
[Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Keep both credits with the tables. No maps, individual addresses, object IDs,
photographs or user metadata are shipped in the package.

## Sample

Each split in `areas.json` lists WGS84 boxes in south, west, north, east order.
For each box, union the way queries below and request tags and centres. The
extract timestamps and SHA-256 digests of the original responses are recorded
in the count tables. A fresh query can reflect later edits.

```overpass
[out:json][timeout:90];
(
  way["roof:shape"]["building"](south,west,north,east);
  way["roof:colour"]["building"](south,west,north,east);
  way["building:colour"]["building"](south,west,north,east);
);
out tags center;
```

The reducer removes duplicate ways and filters on half-open centre bounds.
The training cities are Poznań, Gdańsk, Wrocław, Białystok and Nowy Targ.
The evaluation cities are Kraków, Warsaw, Toruń, Lublin and Szczecin. Whole
areas were assigned before collection. Training used 22,971 in-area ways,
evaluation 14,491. Each task uses only the explicitly tagged subset matching
its categories. A way can contribute both a colour and a shape observation.

The rows in each table follow the area list. Columns follow the group keys in
`recipes/calibration.json`. A garage or house label is a broad proxy for use.
The survey cannot identify a construction system, renovation, exact era, or
an individual building's true architectural identity. Missing tags are
excluded. Sampling varies considerably by city and mapping practice. For
example, Nowy Targ returned only 16 in-area ways, below the per-task threshold
in every group. No rural extrapolation or facade colour fit is made.

## Fitting and checks

Each categorical distribution starts with 96 pseudo-observations in the
author's proportions. Keep a training area with at least 12 matching values
and weight it by at most 64 observations per task. Pool with the prior, retain
the ratios inside each category and round to positive integer weights on a
1000-unit scale. The fitter never sees the evaluation table. The slot keys
and explicitly mapped values are left intact.

Recognized roof colours use six-digit RGB or the name table. Neutral flat
roof samples have a channel spread at most 25 and split at mean values 80
and 130. Warm pitched samples have red at least 18 above both other channels.
The comparisons concern the prior at neutral geographic bias, before an
individual seeded selection. The metric is the multiclass Brier score, the
mean sum of squared differences from the observed one-hot vectors. Lower
values are better.

| Prior | Training observations used | Held out | Authored | Fitted |
|---|---:|---:|---:|---:|
| Single garage form | 4743 | 192 | 0.4288 | 0.2753 |
| Garage row form | 535 | 123 | 0.4827 | 0.5227 |
| Detached pitched form | 1083 | 1953 | 0.3494 | 0.2632 |
| Terrace form | 220 | 186 | 0.3057 | 0.3252 |
| Warehouse form | 58 | 55 | 0.4414 | 0.4408 |
| Neutral flat cover | 10337 | 345 | 0.8530 | 0.7268 |
| Pitched house colour | 276 | 165 | 0.2909 | 0.3072 |
| Pitched apartment colour | 1013 | 131 | 0.4513 | 0.4600 |

Equal-task means improve from 0.4016 to 0.3654 for roof form and 0.5317
to 0.4980 for colour. Observation-weighted means improve from 0.3608 to
0.2853 and 0.6262 to 0.5643. Garage rows, terraces and both pitched colour
tasks regress. These results retain the fixed training rule, including the
regressions. A further fit needs new independent evaluation areas.

Run `node scripts/buildings/calibration.mjs buildings-pl` for the evaluation
and `node --test tests/building_calibration.mjs` for the independent checks.
To regenerate a table from a matching Overpass response, pass `train` or
`test` and the response filename after the package directory. Only the
training table participates in `node scripts/buildings/bake.mjs buildings-pl`.

## Independent yard check

The yard study uses two sources. Building outlines, use codes and parcel
polygons come from the [GUGiK EGiB download service](https://mapy.geoportal.gov.pl/wss/service/PZGIK/EGIB/WFS/UslugaZbiorcza).
The [official key](https://www.gov.pl/web/zagospodarowanieprzestrzenne/infografika-oznaczenia-budynkow-egib-opis)
identifies residential `m` and production, service and utility `g` buildings.
The comparison maps these broad classes to the dwelling and utility register
codes. Public streets and independent farmyard outlines come from
© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
[ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
The classifier never receives the farmyard outlines.

The exploratory set had 123 possible links in 40 yards in four regions.
Requiring identical parcels reduced agreement from 119 to 103. Some farmyards
span multiple parcels. A boundary also missed a rounded vertex by about 6 cm.
Using a shared plot as positive evidence and allowing 15 cm combined rounding
error restored the 119 matches. Both rules were fixed before scoring the
separate evaluation set. Six decimal places of latitude and longitude give
a grid diagonal of about 13–14 cm here, plus rounding to scene centimetres.

Evaluation uses the eight boxes in `yard-areas.json`. From five other regions,
choose up to three non-overlapping 0.009° by 0.015° sites per region, centred on
mapped farmyards, prioritising the number of farmyard centres less than 85 m
from a neighbour. Require four such centres per site. Three regions qualified.
These are intentionally difficult cases with possible competing anchors.

For each complete OSM farmyard polygon, count only building bounding-box centres
occurring in exactly one polygon. Keep yards with exactly one residential
building and at least one utility building. Compare each utility building's
assigned group with that of the dwelling. All residential and utility buildings
in the extract can compete. The control receives the same roads, footprints,
use codes, seed and program. Only the parcel layer changes.

| Evaluation area | Yards | Candidate links | Correct without plots | Correct with plots | Wrong without / with | Unassigned, each run |
|---|---:|---:|---:|---:|---:|---:|
| Centre, 3 sites | 40 | 182 | 143 | 156 | 32 / 19 | 7 |
| Southeast, 3 sites | 7 | 30 | 27 | 27 | 0 / 0 | 3 |
| Plains, 2 sites | 1 | 1 | 1 | 1 | 0 / 0 | 0 |
| **Total** | **48** | **213** | **171** | **184** | **32 / 19** | **10** |

This gives 90.6% agreement among assigned links and 86.4% among all candidates.
The check measures spatial agreement. It cannot verify ownership, construction
date or actual farm operations. Both gains were in the central region. Three
sites yielded no qualifying pair. One multipart building was excluded from
this single-polygon study. Retain the zero rows and diagnostics in `yards.json`.
The table contains counts and response fingerprints only.

To repeat with local extracts, save each WFS 2.0 `GetFeature` response for
`TYPENAMES=dzialki,budynki` and `COUNT=5000` as `<area-key>.gml`, in GML 3.2
with `SRSNAME=urn:ogc:def:crs:EPSG::4326` and the bounding box in that CRS.
Save a single Overpass JSON response as `ways.json`. Union the following
queries for the same boxes and request `out geom qt;`.

```overpass
way["landuse"="farmyard"](south,west,north,east);
way["highway"~"^(unclassified|residential|tertiary|secondary|primary|trunk|motorway|living_street)$"](south,west,north,east);
```

Run `node scripts/buildings/yards.mjs <extract-directory>`. Keep new extracts
separate from the original observations. No network request or survey data
is needed at runtime.
