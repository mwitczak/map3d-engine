// Camera settings in WGS84 and degrees. North is 0°, east is 90°.
// Preparation supplies the summit records independently of the terrain.
export const sites = {
  carynska: {
    title: 'Połonina Caryńska', region: 'Bieszczady', origin: [49.1350755, 22.6089065],
    // Narrow, surveyed crests in the eastern part of the 60 m ring.
    detail: { west:4680, east:7680, south:-1080, north:2880, step:15, parent:60 },
    azimuth: 81.5, pitch: -4.3, vertical: 43, above: 1.65,
  },
  karpacz: {
    title: 'Mały Staw', region: 'Karkonosze', origin: [50.7510482, 15.6953829],
    azimuth: 102.5, pitch: -9.65, vertical: 47.5, above: 1.68,
  },
  gladyszow: {
    title: 'Gładyszów', region: 'Beskid Niski', origin: [49.5157741, 21.2695427],
    azimuth: 303.8, pitch: -11.1, vertical: 48, above: 270,
  },
};
