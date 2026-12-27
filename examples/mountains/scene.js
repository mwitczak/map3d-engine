import { settlement } from './settlement.js';
import { packSource,packTile } from '@map3d/engine';
import { deposits,landscape,groundTiles,weatherField } from './land.js';
import { materials,plants } from './plants.js';

export async function show(renderer,key,season,announce=()=>{},previous) {
  if (previous?.key===key && previous.season===season) return previous;
  announce('Reading elevations');
  const land=previous?.key===key ? previous : await landscape(key);
  const pack=await packSource(JSON.stringify(materials(season,key)));
  renderer.load({ format:1,generator:1,seed:767,materials:{},models:{},packs:[pack],tiles:[] });
  async function send(tiles) {
    const groups=new Map(tiles.map(tile=>[tile.id,tile]));
    const ids=[...groups.keys()];
    await renderer.replaceTiles(ids,id=>({id,packed:packTile(groups.get(id))}),{add:ids});
  }
  announce('Joining elevation grids');
  const snow=season==='winter' ? deposits(land) : null;
  await send(groundTiles(land,snow));
  renderer.setWeatherTerrain(weatherField(land.mesh));
  announce('Fitting paths and houses');
  const works=settlement(land,season);
  await send(works.tiles);
  announce('Growing the forest');
  const {tiles,counts}=plants(land,snow,works);
  await send(tiles);
  return { ...land,season,counts:{...counts,bales:works.bales,buildings:works.buildings,metres:works.metres} };
}
