import { settlement } from './settlement.js';
import { loadScene } from '@map3d/engine';
import { consumeTiles } from '../viewer/tiles.js';
import { deposits,landscape,groundBatches,weatherField } from './land.js';
import { materials,plants } from './plants.js';

export async function show(renderer,key,season,announce=()=>{},previous,signal,compact=false) {
  if (previous?.key===key && previous.season===season) return previous;
  announce('Reading elevations');
  const land=previous?.key===key ? previous : await landscape(key,compact,signal);
  function* upload(tiles) {
    if (compact) yield* consumeTiles(tiles);
    else yield tiles;
  }
  let counts;
  function* layers() {
    announce('Joining elevation grids');
    const snow=season==='winter' ? deposits(land) : null;
    for (const group of groundBatches(land,snow,compact)) yield* upload(group);
    if (!compact) renderer.setWeatherTerrain(weatherField(land.mesh));
    announce('Fitting paths and houses');
    const works=settlement(land,season);
    yield* upload(works.tiles);
    announce('Growing the forest');
    const forest=plants(land,snow,works,compact);
    yield* upload(forest.tiles);
    counts={...forest.counts,bales:works.bales,buildings:works.buildings,metres:works.metres};
  }
  await loadScene(renderer,{ seed:767, pack:materials(season,key), tiles:layers(), signal });
  return { ...land,season,counts };
}
