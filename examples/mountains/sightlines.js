import { rad, tangent } from './geodesy.js';

export function observer(site, ground, east = 0, north = 0) {
  return [east, north, ground.height(east,north)+site.above];
}

export function summits(site, ground, eye = observer(site,ground)) {
  const { toPlane, drop } = tangent(...site.origin);
  return site.peaks.map(([id, name, lat, lon, height]) => {
    const [x,y] = toPlane(lat,lon), z = ground.height(x,y);
    const dx = x-eye[0], dy = y-eye[1], distance = Math.hypot(dx,dy);
    const bearing = (Math.atan2(dx,dy)/rad+360)%360;
    const elevation = Math.atan2(z-eye[2],distance)/rad;
    return { id, name, point:[x,y,z], height, sampled:z+drop(x,y), distance, bearing, elevation };
  });
}

// Project an east/north/up point into the photograph, in fractions of the frame.
export function project(point, eye, { azimuth, pitch, vertical }, aspect) {
  const a = azimuth*rad, p = pitch*rad;
  const [x,y,z] = point.map((v,i)=>v-eye[i]);
  const ahead = x*Math.sin(a)+y*Math.cos(a);
  const depth = ahead*Math.cos(p)+z*Math.sin(p);
  if (depth <= 0) return null;
  const scale = 0.5/(depth*Math.tan(vertical*rad/2));
  return [0.5+scale*(x*Math.cos(a)-y*Math.sin(a))/aspect,
    0.5-scale*(z*Math.cos(p)-ahead*Math.sin(p))];
}
