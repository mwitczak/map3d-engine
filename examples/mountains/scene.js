import { settlement } from './settlement.js';
import { loadScene } from '@map3d/engine';
import { deposits,landscape,groundTiles,weatherField } from './land.js';
import { materials,plants } from './plants.js';

export async function show(renderer,key,season,announce=()=>{},previous,signal) {
  if (previous?.key===key && previous.season===season) return previous;
  announce('Reading elevations');
  const land=previous?.key===key ? previous : await landscape(key);
  let counts;
  function* layers() {
    announce('Joining elevation grids');
    const snow=season==='winter' ? deposits(land) : null;
    yield groundTiles(land,snow);
    renderer.setWeatherTerrain(weatherField(land.mesh));
    announce('Fitting paths and houses');
    const works=settlement(land,season);
    yield works.tiles;
    announce('Growing the forest');
    const forest=plants(land,snow,works);
    yield forest.tiles;
    counts={...forest.counts,bales:works.bales,buildings:works.buildings,metres:works.metres};
  }
  await loadScene(renderer,{ seed:767, pack:materials(season,key), tiles:layers(), signal });
  return { ...land,season,counts };
}
