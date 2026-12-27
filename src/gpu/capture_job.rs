use super::*;
use std::mem::{replace, take};

/// Keep exactly the resources that vary with the camera, sample count, output
/// format or optical history. Shared maps and streaming edits are serialized
/// by the SDK. No tiles, actor meshes or texture packs are copied.
struct Live {
    size: Extent3d,
    samples: u32,
    format: TextureFormat,
    peak: f32,
    targets: Targets,
    pipeline: Pipelines,
    cutaway: Pipelines,
    air: Air,
    overlay: Overlay,
    plants: Option<foliage::LivePlants>,
    moving: Streams,
    lights: [Buffer; 2],
    detail: detail::SavedDetail,
    shadows: Shadows,
    had_bloom: bool,
    lens: Lens,
    indirect: Option<Indirect>,
    mirror: Option<Mirror>,
    wet_mirror: Option<Mirror>,
    reflections: Option<Reflections>,
    volumetrics: Option<Volumetrics>,
    meter: Option<Meter>,
    gi: GiProbes,
    walls: Option<wall_light::WallLight>,
    optics: optics::Optics,
    weather: Option<weather_view::WeatherView>,
    timer: Option<Timer>,
    frames: u64,
}

impl Live {
    fn suspend(e: &mut Engine, enclosed: bool) -> Self {
        let device = &e.device;
        let split = e.indirect.is_some();
        let lens = lens_pipeline(device, FORMAT, 1, split);
        let indirect = split.then(|| Indirect::new(device, 1));
        let optics = optics::Optics::new(device, 0);
        let targets = Targets::new(device, SIZE, &lens, &e.camera, 1, indirect.as_ref(), &optics);
        let gi = GiProbes::new(device);
        // A new tracker fills every dirty page before the first probe solve.
        // The live tracker ordinarily publishes just six blocks per frame.
        let walls = enclosed.then(|| replace(&mut e.detail.wall_light, wall_light::WallLight::new(device)));
        let inputs = Inputs {
            camera: &e.camera,
            shadows: Some(e.shadows.maps()),
            mirrors: &e.blank,
            cards: &e.cards,
            grids: &e.grids,
            lights: &e.light_data,
            light_cells: &e.light_cells,
            probes: &gi.probes,
            detail: &e.detail,
            optics: &optics,
        };
        let shader = world_shader(device);
        let build = |cutaway| {
            let mut pipeline = Pipelines::new(
                device,
                &shader,
                inputs,
                Style { samples: 1, indirect: split, cutaway, hollow: false, rare: e.pipeline.rare() },
            );
            if e.pipeline.has_cutouts() {
                pipeline.support_cutouts(device, &shader, inputs);
            }
            if e.pipeline.has_wires() {
                pipeline.support_wires(device, &shader, inputs);
            }
            if e.pipeline.has_blades() {
                pipeline.support_blades(device, &shader, inputs);
            }
            pipeline
        };
        let (pipeline, cutaway) = (build(false), build(true));
        let air = Air::new(device, &shader, &e.camera, e.shadows.maps()[3], HDR, 1, split, &optics);
        let plants = e.plants.as_mut().map(|p| p.suspend(device, split));
        Self {
            size: replace(&mut e.size, SIZE),
            samples: replace(&mut e.samples, 1),
            format: replace(&mut e.format, FORMAT),
            peak: replace(&mut e.display_peak, 1.),
            targets: replace(&mut e.targets, targets),
            pipeline: replace(&mut e.pipeline, pipeline),
            cutaway: replace(&mut e.cutaway, cutaway),
            air: replace(&mut e.air, air),
            overlay: take(&mut e.overlay),
            plants,
            // Streams destroys its buffer on drop. Give the exposure a
            // private stream and let it grow for the frozen actors only.
            moving: replace(&mut e.moving, Streams::reserve(device, "capture actors", 4)),
            lights: [e.light_data.clone(), e.light_cells.clone()],
            detail: detail::SavedDetail::new(&e.detail),
            shadows: e.shadows.clone(),
            had_bloom: e.bloom.is_some(),
            walls,
            lens: replace(&mut e.lens, lens),
            indirect: replace(&mut e.indirect, indirect),
            mirror: e.mirror.take(),
            wet_mirror: e.wet_mirror.take(),
            reflections: e.reflections.take(),
            volumetrics: e.volumetrics.take(),
            meter: e.meter.take(),
            gi: replace(&mut e.gi, gi),
            optics: replace(&mut e.optics, optics),
            weather: e.weather.take(),
            timer: replace(&mut e.timer, Timer::new(device, &e.queue)),
            frames: take(&mut e.frames),
        }
    }

    fn restore(self, e: &mut Engine) {
        // Release view-local groups before the pass targets and the optical
        // resources they reference, including both reflected camera views.
        if let Some(weather) = e.weather.as_mut() {
            weather.unbind();
        }
        e.weather = self.weather;
        e.size = self.size;
        e.samples = self.samples;
        e.format = self.format;
        e.display_peak = self.peak;
        e.targets = self.targets;
        e.pipeline = self.pipeline;
        e.cutaway = self.cutaway;
        e.air = self.air;
        e.overlay = self.overlay;
        if let (Some(live), Some(plants)) = (self.plants, &mut e.plants) {
            plants.restore(live);
        }
        e.moving = self.moving;
        [e.light_data, e.light_cells] = self.lights;
        self.detail.restore(&mut e.detail);
        e.shadows = self.shadows;
        if e.shadows.shelter.is_none() {
            e.sheltered = None;
        }
        if !self.had_bloom {
            e.bloom = None;
        }
        e.lens = self.lens;
        e.indirect = self.indirect;
        e.mirror = self.mirror;
        e.wet_mirror = self.wet_mirror;
        e.reflections = self.reflections;
        e.volumetrics = self.volumetrics;
        e.meter = self.meter;
        e.gi = self.gi;
        if let Some(walls) = self.walls {
            e.detail.wall_light = walls;
        }
        e.optics = self.optics;
        e.timer = self.timer;
        e.frames = self.frames;
        // The live bind groups still reference exactly these handles.
        // No GPU allocations or rebinding are needed after an error.
    }
}

pub(crate) struct Job {
    #[cfg(target_arch = "wasm32")]
    lifetime: std::rc::Rc<()>,
    live: Live,
    shot: Shot,
    frame: Frame,
    dynamics: Option<FrameDynamics>,
}

impl Job {
    pub fn begin(e: &mut Engine, input: crate::FrameInput, options: Options) -> Result<Self> {
        if e.scene.is_none() {
            return Err("load a scene first".into());
        }
        if !matches!(options.samples, 16 | 32 | 64)
            || !(0.001..=0.1).contains(&options.sensor_height_m)
            || !(0.5..=128.).contains(&options.f_number)
        {
            return Err("invalid capture options".into());
        }
        let (mut frame, mut dynamics) = input.into_parts();
        validate_frame(&frame, dynamics.as_ref())?;
        frame.camera.blur = 0.;
        if let Some(fx) = dynamics.as_mut().and_then(|d| d.effects.as_mut()) {
            fx.auto_exposure = None;
            fx.depth_of_field = None;
            fx.soft_shadows = 0.;
            fx.tilt = 0.;
        }
        let shot = Shot::new(&e.device, options, SIZE);
        let enclosed = dynamics
            .as_ref()
            .and_then(|d| d.effects.as_ref())
            .is_some_and(|fx| fx.wall_shelter > 0. || fx.wall_bounce > 0.);
        let live = Live::suspend(e, enclosed);
        Ok(Self {
            #[cfg(target_arch = "wasm32")]
            lifetime: std::rc::Rc::new(()),
            shot,
            live,
            frame,
            dynamics,
        })
    }

    /// The map promise can be fulfilled just before the host cancels.
    /// A callback must never read a buffer destroyed by that cancellation.
    #[cfg(target_arch = "wasm32")]
    pub fn readback_lifetime(&self) -> std::rc::Weak<()> {
        std::rc::Rc::downgrade(&self.lifetime)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn live_timings(&self) -> Option<[f64; PARTS]> {
        self.live.timer.as_ref()?.latest()
    }
    #[cfg(target_arch = "wasm32")]
    pub fn live_measured(&self) -> Vec<Measured> {
        self.live.timer.as_ref().map(Timer::take).unwrap_or_default()
    }

    #[cfg(target_arch = "wasm32")]
    pub fn timings_pending(&self, e: &Engine) -> bool {
        e.timer.as_ref().is_some_and(Timer::pending)
    }

    pub fn sample(&mut self, e: &mut Engine) -> Result<(Buffer, bool)> {
        let shot = &mut self.shot;
        if shot.index >= shot.samples {
            return Err("capture already complete".into());
        }
        shot.index += 1;
        shot.jitter = halton(shot.index, 17, shot.options.seed);
        e.queue.write_buffer(&shot.counter, 0, bytemuck::cast_slice(&[shot.index, SIZE.width]));
        e.render(&self.frame, self.dynamics.as_ref(), &shot.view, Some(shot))?;
        Ok((shot.readback.clone(), shot.index == shot.samples))
    }

    /// Nominal payload of the active capture targets, moments, staging, overlays,
    /// timer buffers, optical textures and probe volumes. Excludes driver memory and shared scene caches.
    pub fn bytes(&self, e: &Engine) -> u64 {
        let t = &e.targets;
        let mut bytes = PIXELS * (8 + 4 + 16 + 4 + 4) + self.shot.counter.size();
        bytes += t.veil.state.size() + e.overlay.instance_bytes() + e.timer.as_ref().map_or(0, Timer::buffer_bytes);
        bytes += e.moving.buffer.size()
            + self.live.detail.added_bytes(&e.detail)
            + e.shadows.added_bytes(&self.live.shadows);
        for (now, before) in [&e.light_data, &e.light_cells].into_iter().zip(&self.live.lights) {
            if now != before {
                bytes += now.size();
            }
        }
        if let (Some(saved), Some(plants)) = (&self.live.plants, &e.plants) {
            bytes += saved.added_bytes(plants);
        }
        if t.indirect.is_some() {
            bytes += PIXELS * 20;
        }
        if t.contact.is_some() {
            bytes += PIXELS / 4;
        }
        if t.bloom.is_some() {
            bytes += PIXELS;
        }
        if t.volumetrics.is_some() {
            bytes += PIXELS * 4;
        }
        if self.live.walls.is_some() && self.shot.index > 0 {
            bytes += 384 * 384 * 5 * 8;
        }
        if e.reflections.is_some() {
            let pixels = if self.shot.samples == 16 { PIXELS / 4 } else { PIXELS };
            bytes += pixels * 16;
            // Photo air borrows the main opaque pair for both views.
            for mirror in [&e.mirror, &e.wet_mirror].into_iter().flatten() {
                if !mirror.photo() {
                    bytes += pixels * 4;
                }
            }
        }
        bytes += 32 * 32 * 72 * 8;
        if e.gi.active() {
            bytes += 64 * 64 * 32 * 68 + 32 * 32 * 16 * 64 + 256 * 256;
        }
        bytes + e.weather_bytes()
    }

    #[cfg(all(test, not(target_arch = "wasm32")))]
    pub(super) fn moments(&self) -> &Buffer {
        &self.shot.moments
    }

    pub fn end(self, engine: &mut Engine) {
        self.live.restore(engine);
    }
}
