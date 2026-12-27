// Frozen camera, weather and traffic fixtures for the public scenes.
// Each requested image gets exactly four settled frames before readback.
const view = (eye, target, hour, season = 'summer', weather = 'clear', time = 3, fovY) => ({
  time, camera: { eye, target, fovY }, choice: { hour, weather, season },
});
const yard = view([25, -18, 16], [0, 15, 4], 15, 'autumn', 'clear', 4.7);
const suburb = view([333, -21, 16], [298, 20, 3], 10);
const market = view([822, -21, 14], [859, 12, 10], 15.9, 'summer', 'clear', 4.2);
const estate = view([645, -38, 21], [610, 21, 9], 9.1);
const night = view([645, -38, 21], [610, 21, 9], 21, 'autumn', 'clear', 7.7);
const core = view([-83, -204, 21.5], [-26, -100, 13], 9.28);
const wet = { time: 42, choice: { season: 'summer', hour: 15.8, weather: 'storm' } };
const cut = { ...view([-130, -100, 24], [0, 0, 9], 11), cameraOptions: { cutaway: { center: [0, 0, 9], radius: 5 } } };
const high = view([395, -380, 1500], [395, 0, 0], 10.1, 'summer', 'clear', 3, 1.07);
const drive = view([240, -2.7, 5], [276, 2.8, 1.8], 10.1, 'summer', 'clear', 75 / 9.8);
const roof = view([-130, -100, 62], [0, 0, 9], 15, 'summer', 'clear', 4);
export const frames = {
  poznan: { core, roof, wet, cut },
  valley: {
    yard, market, estate, suburb, night, high, drive,
    pedestrian: view([-1.5, 2.5, 2.2], [-5, 9, 1.9], 15.5),
    side: view([19, 3, 3], [4, 17, 3.5], 13.8),
    under: view([904, 9, 1.8], [906, 32, 3], 13.8),
    neighbourhood: view([641, -88, 125], [628, 25, 4], 11, 'summer', 'cloudy'),
    low: view([9, -112, 290], [30, 0, 2], 11.6),
    middle: view([440, -227, 750], [442, 0, 0], 16.8, 'summer', 'clear', 4, 1),
    mist: view([-16, -15, 16], [5, 16, 5], 13, 'winter', 'fog', 5),
    snow: view([42, -19, 13], [50, 17, 3], 12, 'winter', 'snow', 5),
    evening: view([928, -24, 18], [879, 12, 9], 17.65, 'summer', 'clear', 4.3),
  },
};
export const recordings = {
  poznan: {
    core: { view: core },
    urban: { view: view([-22, -104, 20], [16, 12, 14], 12.6, 'summer', 'clear', 12),
      end: { eye: [3, -27, 20], target: [38, 57, 14] }, frames: 360 },
    wet: { view: wet },
    cut: { view: cut },
  },
  valley: {
    yard: { view: yard }, estate: { view: estate }, market: { view: market }, suburb: { view: suburb },
    village: { view: drive, end: { eye: [308.6, -2.7, 5], target: [344.6, 2.8, 1.8] }, frames: 420 },
    night: { view: night },
    ascent: { view: view([617, -32, 20], [608, 22, 3], 11, 'summer', 'clear', 4, 1.07),
      end: high.camera, frames: 240, spacing: 65 },
    pan: { view: high, end: { eye: [950, -380, 1500], target: [950, 0, 0] }, frames: 180, spacing: 65 },
  },
};
export const options = (site, tier, mode) => ({ width: 1920, site, tier, mode, worker: true,
  focus: site === 'poznan' ? core.camera.eye : yard.camera.eye, preset: site === 'poznan' ? 'urban' : 'lowlands' });
