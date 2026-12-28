import { worldToScreen } from '../../kit/index.js';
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

export function cameraAt(eye, { azimuth, pitch, vertical }, reach = 20) {
  const a = azimuth*rad, p = pitch*rad;
  const target = [eye[0]+reach*Math.sin(a)*Math.cos(p), eye[1]+reach*Math.cos(a)*Math.cos(p), eye[2]+reach*Math.sin(p)];
  return { eye, target, fovY:vertical*rad };
}

// Returns screen coordinates as fractions of width and height.
export function project(point, eye, view, aspect) {
  const pixel = worldToScreen(cameraAt(eye,view), { width:aspect, height:1 }, point);
  return pixel ? [pixel.x/aspect, pixel.y] : null;
}
