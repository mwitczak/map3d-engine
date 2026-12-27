"""Read a regional OpenStreetMap PBF with pyosmium and stream the survey to project.mjs."""
import json
import sys
import osmium

# Only geometry and tags that describe its appearance. Keep each way whole.
features = "natural landuse building building:part railway highway leisure man_made waterway seamark:type harbour amenity".split()
attributes = set(features + """
    height width building:levels building:colour building:material roof:colour roof:shape
    roof:material roof:height roof:levels roof:orientation roof:direction building:use
    tourism sport area surface lanes service tunnel bridge religion
    denomination historic parking footway subtype gauge electrified
""".split())


def within(p, west, south, east, north):
    return p.valid() and west <= p.lon <= east and south <= p.lat <= north


def local(p):
    return within(p, 18.635, 54.679, 18.73, 54.722)


def emit(identifier, item, line, holes=()):
    tags = {k: v for k, v in item.tags if k in attributes}
    print(json.dumps([identifier, tags, line, holes], separators=(',', ':')))


def coords(nodes):
    return [[n.lat, n.lon] for n in nodes if n.location.valid()]


def survey(source):
    data = osmium.FileProcessor(source).with_areas(osmium.filter.KeyFilter('landuse', 'natural', 'building'))
    data.with_filter(osmium.filter.KeyFilter(*features))
    print(json.dumps(data.header.get('osmosis_replication_timestamp')))
    for w in data:
        if w.is_node():
            if ('seamark:type' in w.tags or w.tags.get('man_made') == 'lighthouse') and local(w.location):
                emit('n' + str(w.id), w, [[w.lat, w.lon]])
        elif w.is_area():
            if w.from_way():
                continue
            for i, ring in enumerate(w.outer_rings()):
                if any(local(n.location) for n in ring):
                    emit(f'r{w.orig_id()}.{i}', w, coords(ring), [coords(h) for h in w.inner_rings(ring)])
        elif w.is_way() and len(w.nodes) > 1:
            if w.tags.get('natural') == 'coastline':
                if not any(within(n.location, 18.18, 54.32, 19.49, 54.86) for n in w.nodes):
                    continue
            elif not any(local(n.location) for n in w.nodes):
                continue
            emit(w.id, w, coords(w.nodes))


if __name__ == '__main__':
    survey(sys.argv[1])
