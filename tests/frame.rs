use map3d_engine::{validate_frame, Frame, FrameInput};

const BASE: &str = include_str!("../fixtures/frame.json");
const DYNAMIC: &str = include_str!("../fixtures/dynamic.json");

fn checked(json: &str) -> Result<(), String> {
    let (frame, dynamics) = serde_json::from_str::<FrameInput>(json)
        .map_err(|error| error.to_string())?.into_parts();
    validate_frame(&frame, dynamics.as_ref())
}

#[test]
fn old_and_extended_frames_share_the_same_camera_and_pose_rules() {
    let old: Frame = serde_json::from_str(BASE).unwrap();
    let input: FrameInput = serde_json::from_str(BASE).unwrap();
    assert_eq!(serde_json::to_string(&input).unwrap(), serde_json::to_string(&old).unwrap());
    checked(BASE).unwrap();
    let input: FrameInput = serde_json::from_str(DYNAMIC).unwrap();
    checked(&serde_json::to_string(&input).unwrap()).unwrap();
    let (frame, data) = input.into_parts();
    let data = data.unwrap();
    assert_eq!(data.signals[&frame.actors[0].id].indicator, -1);
    assert_eq!(data.environment.as_ref().unwrap().wetness, 0.4);
    validate_frame(&frame, None).unwrap();
    validate_frame(&frame, Some(&data)).unwrap();
}

#[test]
fn live_edge_filter_is_optional_and_independent_of_the_film_curve() {
    use serde_json::{json, Value};
    let mut scene: Value = serde_json::from_str(DYNAMIC).unwrap();
    scene["dynamics"]["effects"] = json!({ "agx": true, "edgeAa": true, "compactShading": true });
    let input: FrameInput = serde_json::from_value(scene.clone()).unwrap();
    let encoded = serde_json::to_value(input).unwrap();
    let effects = &encoded["dynamics"]["effects"];
    assert_eq!(effects["edgeAa"], true);
    assert_eq!(effects["compactShading"], true);
    assert_eq!(effects["agx"], true);
    scene["dynamics"]["effects"] = json!({});
    let input: FrameInput = serde_json::from_value(scene.clone()).unwrap();
    let encoded = serde_json::to_value(input).unwrap();
    let effects = &encoded["dynamics"]["effects"];
    assert!(effects.get("edgeAa").is_none());
    assert!(effects.get("compactShading").is_none());
    scene["dynamics"]["effects"] = json!({ "compactShading": 1 });
    assert!(serde_json::from_value::<FrameInput>(scene.clone()).is_err());
    scene["dynamics"]["effects"] = json!({});
    scene["dynamics"]["effects"]["edgeAa"] = json!(1);
    assert!(serde_json::from_value::<FrameInput>(scene).is_err());
}

#[test]
fn rejects_malformed_or_ambiguous_wire_data() {
    use serde_json::{json, Value};
    let original: Value = serde_json::from_str(DYNAMIC).unwrap();
    let positional = json!([true, true, true, false, -1]);
    let environment = json!([1.5, 0.25, 0.8, 0, 0.4, 0.2, 0]);
    let dynamics = json!([1, original["dynamics"]["environment"], {}]);
    let frame = json!([42, 0.7, original["camera"], original["actors"], original["dynamics"]]);
    for (path, replacement, reason) in [
        ("/dynamics/version", json!(2), "unsupported dynamics version"),
        ("/actors/0/id", json!("other"), "unknown signal actor"),
        ("/dynamics/signals/mobile~17/indicator", json!(3), "invalid indicator"),
        ("/dynamics/environment/wetness", json!(-1), "invalid frame environment"),
        ("/dynamics/environment/daylight", json!(5), "invalid frame environment"),
        ("/dynamics/environment/sunElevation", json!(2), "invalid frame environment"),
        ("/dynamics/environment/sunAzimuth", json!(-1), "invalid frame environment"),
        ("/seconds", json!(-1), "invalid time"),
        ("/actors/0/scale/0", json!(0), "invalid transform or tint"),
        ("/dynamics/signals/mobile~17/headlights", json!(1), "expected a boolean"),
        ("/dynamics/environment/rain", Value::Null, "expected f32"),
        ("/dynamics/signals/mobile~17", positional, "Signals object"),
        ("/dynamics/environment", environment, "Environment object"),
        ("/dynamics/environment", Value::Null, "Environment object"),
        ("/dynamics", dynamics, "FrameDynamics object"),
        ("/dynamics", Value::Null, "FrameDynamics object"),
        ("", frame, "FrameInput object"),
    ] {
        let mut bad = original.clone();
        *bad.pointer_mut(path).unwrap() = replacement;
        let error = checked(&bad.to_string()).unwrap_err();
        assert!(error.contains(reason), "{path}: {error}");
    }
    let mut unknown = original.clone();
    unknown["dynamics"]["environment"]["fog"] = json!(0);
    assert!(checked(&unknown.to_string()).unwrap_err().contains("unknown field"));
    let key = r#""mobile/7":"#;
    let signal = &original["dynamics"]["signals"]["mobile/7"];
    let duplicate = original.to_string().replace(key, &format!("{key}{signal},{key}"));
    assert!(checked(&duplicate).unwrap_err().contains("duplicate registry ID"));
    let duplicate = original.to_string().replace(r#""indicator":"#, r#""indicator":1,"indicator":"#);
    assert!(checked(&duplicate).unwrap_err().contains("duplicate field"));
}

#[test]
fn tilts_require_a_finite_pair_for_a_unique_current_actor() {
    let input = |map: &str| DYNAMIC.replace(r#""version": 1"#, &format!(r#""version": 1, "tilts": {map}"#));
    let json = input(r#"{"mobile/7":[0.03,-0.01]}"#);
    checked(&json).unwrap();
    for bad in ["null", "[]", r#"{"missing":[0,0]}"#, r#"{"mobile/7":[0]}"#,
                r#"{"mobile/7":[null,0]}"#, r#"{"mobile/7":[0,0],"mobile/7":[0,1]}"#] {
        assert!(checked(&input(bad)).is_err(), "{bad}");
    }
    let (frame, dynamics) = serde_json::from_str::<FrameInput>(&json).unwrap().into_parts();
    let mut dynamics = dynamics.unwrap();
    dynamics.tilts.get_mut("mobile/7").unwrap()[0] = f32::NAN;
    assert_eq!(validate_frame(&frame, Some(&dynamics)).unwrap_err(), "invalid actor tilt");
}

#[test]
fn native_nonfinite_values_are_rejected_without_serialization() {
    let (mut frame, mut dynamics) = serde_json::from_str::<FrameInput>(DYNAMIC).unwrap().into_parts();
    dynamics.as_mut().unwrap().environment.as_mut().unwrap().snow = f32::NAN;
    assert_eq!(validate_frame(&frame, dynamics.as_ref()).unwrap_err(), "invalid frame environment");
    frame.actors[0].at[2] = f32::INFINITY;
    assert_eq!(validate_frame(&frame, None).unwrap_err(), "invalid transform or tint");
}

#[test]
fn lunar_input_is_optional_and_validated_as_a_unit() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["environment"]["moon"] = json!({
        "azimuth": 0.2, "elevation": -1, "strength": 0
    });
    checked(&frame.to_string()).unwrap();
    for invalid in [Value::Null, json!([0, 0, 0.5]), json!({"strength": 1}),
        json!({"azimuth": 6.4, "elevation": 0, "strength": 1}),
        json!({"azimuth": 1, "elevation": -1.6, "strength": 1}),
        json!({"azimuth": 1, "elevation": 1, "strength": 1.1})] {
        frame["dynamics"]["environment"]["moon"] = invalid;
        assert!(checked(&frame.to_string()).is_err());
    }
}

#[test]
fn atmospheric_controls_are_explicit_finite_fractions() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    let air = json!({"fog": 1, "wind": 0.5, "sunScale": 0, "snowCover": 0.8});
    frame["dynamics"]["environment"]["atmosphere"] = air.clone();
    checked(&frame.to_string()).unwrap();
    for field in ["fog", "wind", "sunScale", "snowCover"] {
        for bad in [json!(-0.02), json!(1.1), Value::Null] {
            let mut input = frame.clone();
            input["dynamics"]["environment"]["atmosphere"][field] = bad;
            assert!(checked(&input.to_string()).is_err(), "{input}");
        }
    }
    for bad in [json!([1, 0.5, 0, 0.8]), Value::Null, json!({"fog":1})] {
        frame["dynamics"]["environment"]["atmosphere"] = bad;
        assert!(checked(&frame.to_string()).is_err());
    }
}

#[test]
fn lens_and_surface_effects_are_opt_in_finite_named_values() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["effects"] = json!({});
    let input: FrameInput = serde_json::from_value(frame.clone()).unwrap();
    let fx = input.dynamics.unwrap().effects.unwrap();
    assert_eq!((fx.tilt, fx.focus_band, fx.saturation, fx.bloom), (0.28, 0.07, 1., 0.));
    assert!(!fx.srgb_input && !fx.surface_detail);
    assert_eq!(fx.sun_veil, 0.);
    assert!(serde_json::to_value(&fx).unwrap().get("sunVeil").is_none());
    frame["dynamics"]["effects"] = json!({
        "tilt": -1, "focusBand": 0.65, "exposure": 5, "saturation": 2, "warmth": 1,
        "bloom": 1, "sunVeil": 1, "relief": 1, "reflections": 1, "vignette": 0.8, "srgbInput": true
    });
    checked(&frame.to_string()).unwrap();
    for invalid in [
        json!({"tilt": 1.1}), json!({"focusBand": 0.66}), json!({"saturation": 2.5}),
        json!({"exposure": -6}), json!({"warmth": -1.1}), json!({"bloom": 1.2}),
        json!({"sunVeil": -0.01}), json!({"sunVeil": 1.01}), json!({"sunVeil": null}),
        json!({"relief": -1}), json!({"reflections": 2}), json!({"srgbInput": 1}),
        json!({"vignette": null}), json!({"unknown": 1}), json!([]), Value::Null,
    ] {
        frame["dynamics"]["effects"] = invalid;
        assert!(checked(&frame.to_string()).is_err());
    }
    let (frame, data) = serde_json::from_str::<FrameInput>(DYNAMIC).unwrap().into_parts();
    let mut data = data.unwrap();
    data.effects = Some(map3d_engine::RenderEffects {
        exposure: f32::NAN, ..Default::default()
    });
    assert_eq!(validate_frame(&frame, Some(&data)).unwrap_err(), "invalid render effects");
}

#[test]
fn atmospheric_layers_and_growth_use_explicit_controls() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["environment"]["heightFog"] = json!({"base": -15, "scale": 45});
    frame["dynamics"]["environment"]["seasons"] =
        json!({"spring": 0.1, "summer": 0.6, "autumn": 0.2, "winter": 0});
    frame["dynamics"]["effects"] = json!({"sky": 1});
    checked(&frame.to_string()).unwrap();
    for (field, invalid) in [
        ("heightFog", json!({"base": 0, "scale": 0})),
        ("heightFog", json!({"base": 0, "scale": 100001})),
        ("heightFog", json!({"base": 0, "scale": 10, "haze": 1.5})),
        ("heightFog", json!([1, 100])),
        ("seasons", json!({"spring": 1, "summer": 1, "autumn": -0.5, "winter": 1})),
        ("seasons", json!({"autumn": 1})),
        ("seasons", Value::Null),
    ] {
        let mut candidate = frame.clone();
        candidate["dynamics"]["environment"][field] = invalid;
        assert!(checked(&candidate.to_string()).is_err());
    }
    frame["dynamics"]["effects"]["sky"] = json!(2);
    assert!(checked(&frame.to_string()).is_err());
    frame["dynamics"]["effects"] = json!({"clouds": 0.6, "mirror": -2.5, "shadowRange": 800, "nearShadowRange": 40, "wetMirror": -0.5, "weatherShelter": 80,
        "softShadows": 1, "groundVariation": 0.5, "groundContact": 0.7, "wallShelter": 1, "wallBounce": 0.5, "shadeTint": 0, "precipitation": 8, "waves": 0, "crownShading": 1, "fogGlow": 0.5, "cloudDepth": 1, "wireAa": false, "agx": true, "surfaceDetail": true});
    checked(&frame.to_string()).unwrap();
    let parsed: FrameInput = serde_json::from_str(DYNAMIC).unwrap();
    assert!(parsed.dynamics.as_ref().and_then(|d| d.effects.as_ref()).is_none_or(|e| e.wire_aa));
    for effects in [json!({"clouds": 1.1}), json!({"mirror": null}), json!({"shadowRange": 0}),
        json!({"nearShadowRange": 0.5}), json!({"nearShadowRange": 10_001}), json!({"nearShadowRange": null}),
        json!({"wetMirror": null}), json!({"wetMirror": "0"}), json!({"weatherShelter": 0}), json!({"weatherShelter": 10_001}), json!({"weatherShelter": null}),
        json!({"softShadows": 1.1}), json!({"groundVariation": -0.1}), json!({"groundContact": 1.1}), json!({"groundContact": null}), json!({"wallShelter": 1.1}), json!({"wallShelter": null}), json!({"wallBounce": -0.1}), json!({"shadeTint": 1.1}), json!({"shadeTint": null}), json!({"precipitation": 0.5}),
        json!({"precipitation": 9}), json!({"waves": 1.5}), json!({"crownShading": 2}), json!({"fogGlow": -1}), json!({"cloudDepth": 1.1}), json!({"wireAa": 1}), json!({"agx": 1}), json!({"surfaceDetail": 1})] {
        frame["dynamics"]["effects"] = effects;
        assert!(checked(&frame.to_string()).is_err());
    }
}

#[test]
fn focus_exposure_and_colour_table_are_checked_options() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["effects"] = json!({});
    let input: FrameInput = serde_json::from_value(frame.clone()).unwrap();
    let plain = input.dynamics.unwrap().effects.unwrap();
    assert!(plain.lut == 0. && plain.depth_of_field.is_none() && plain.auto_exposure.is_none());
    let text = serde_json::to_string(&plain).unwrap();
    assert!(!text.contains("depthOfField") && !text.contains("autoExposure"));

    frame["dynamics"]["effects"] = json!({"depthOfField": {}, "autoExposure": {}, "lut": 1});
    let input: FrameInput = serde_json::from_value(frame.clone()).unwrap();
    let effects = input.dynamics.unwrap().effects.unwrap();
    let (focus, exposure) = (effects.depth_of_field.unwrap(), effects.auto_exposure.unwrap());
    assert_eq!((focus.focus, focus.radius, focus.near_falloff, focus.far_falloff), (None, 8., 0.85, 0.85));
    assert_eq!([exposure.speed, exposure.min_ev, exposure.max_ev, exposure.compensation, exposure.low, exposure.high],
        [1.5, -2., 2., 0., 0.1, 0.9]);

    let mut try_effects = |effects: Value| {
        frame["dynamics"]["effects"] = effects;
        checked(&frame.to_string()).is_ok()
    };
    for good in [json!({"depthOfField": {"focus": 0.1, "radius": 32, "nearFalloff": 0.05, "farFalloff": 20}}),
        json!({"depthOfField": {"radius": 0}}), json!({"lut": 0.5}),
        json!({"autoExposure": {"speed": 0, "minEv": 1, "maxEv": 1, "compensation": -5, "low": 0, "high": 1}})] {
        assert!(try_effects(good.clone()), "{good}");
    }
    for bad in [json!({"depthOfField": null}), json!({"depthOfField": 8}), json!({"depthOfField": {"focus": 0}}), json!({"depthOfField": {"focus": null}}),
        json!({"depthOfField": {"radius": 33}}), json!({"depthOfField": {"radius": -1}}), json!({"depthOfField": {"nearFalloff": 0}}),
        json!({"depthOfField": {"farFalloff": 21}}), json!({"depthOfField": {"blur": 3}}),
        json!({"autoExposure": null}), json!({"autoExposure": true}), json!({"autoExposure": {"speed": -1}}), json!({"autoExposure": {"speed": 21}}),
        json!({"autoExposure": {"minEv": -9}}), json!({"autoExposure": {"minEv": 1, "maxEv": 0}}), json!({"autoExposure": {"compensation": 6}}),
        json!({"autoExposure": {"low": 0.5, "high": 0.5}}), json!({"autoExposure": {"low": -0.1}}), json!({"autoExposure": {"high": 1.1}}),
        json!({"lut": -0.1}), json!({"lut": 1.1}), json!({"lut": null}), json!({"lut": "warm"})] {
        assert!(!try_effects(bad.clone()), "{bad}");
    }
}

#[test]
fn light_in_the_air_and_a_deck_of_clouds_are_checked_options() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["effects"] = json!({});
    let plain = serde_json::from_value::<FrameInput>(frame.clone()).unwrap().dynamics.unwrap();
    assert!(plain.effects.as_ref().unwrap().volumetrics.is_none() && plain.environment.as_ref().unwrap().clouds.is_none());
    let text = serde_json::to_string(&plain).unwrap();
    assert!(!text.contains("volumetrics") && !text.contains(r#""clouds":{"#));

    frame["dynamics"]["effects"]["volumetrics"] = json!({});
    frame["dynamics"]["environment"]["clouds"] = json!({});
    let data = serde_json::from_value::<FrameInput>(frame.clone()).unwrap().dynamics.unwrap();
    let (air, deck) = (data.effects.unwrap().volumetrics.unwrap(), data.environment.unwrap().clouds.unwrap());
    assert_eq!([air.sun, air.lights, air.density, air.anisotropy, air.range], [1., 1., 0.001, 0.6, 200.]);
    assert_eq!(([deck.cover, deck.storm, deck.flash], deck.drift, deck.flash_at), ([0.6, 0., 0.], None, None));

    for (path, good, bad) in [
        ("/dynamics/effects/volumetrics", vec![json!({"sun": 0, "lights": 4, "density": 0, "anisotropy": 0.9, "range": 2000})],
            vec![Value::Null, json!(true), json!([1, 1, 0, 0, 9]), json!({"sun": 4.1}), json!({"lights": -1}), json!({"density": 0.11}),
                json!({"anisotropy": 0.95}), json!({"anisotropy": -0.1}), json!({"range": 0.5}), json!({"range": 2001}), json!({"steps": 4})]),
        ("/dynamics/environment/clouds", vec![json!({"cover": 1, "storm": 1, "flash": 1, "drift": -40, "flashAt": [5, -9]})],
            vec![Value::Null, json!(0.6), json!([1, 1]), json!({"cover": 1.1}), json!({"storm": -0.1}), json!({"flash": 2}),
                json!({"drift": null}), json!({"drift": 2e7}), json!({"flashAt": [1]}), json!({"flashAt": [1e9, 0]}), json!({"base": 1})]),
    ] {
        for (value, valid) in good.into_iter().map(|v| (v, true)).chain(bad.into_iter().map(|v| (v, false))) {
            let mut candidate = frame.clone();
            *candidate.pointer_mut(path).unwrap() = value.clone();
            assert_eq!(checked(&candidate.to_string()).is_ok(), valid, "{path} {value}");
        }
    }
}

#[test]
fn standing_water_and_ice_are_optional_fractions() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    let input: FrameInput = serde_json::from_value(frame.clone()).unwrap();
    let plain = input.dynamics.unwrap().environment.unwrap();
    assert_eq!([plain.puddles, plain.ice_cover], [0.; 2]);
    for field in ["puddles", "iceCover"] {
        for good in [json!(0), json!(0.5), json!(1)] {
            frame["dynamics"]["environment"][field] = good;
            checked(&frame.to_string()).unwrap();
        }
        for bad in [json!(-0.1), json!(1.1), json!("1"), Value::Null] {
            let mut candidate = frame.clone();
            candidate["dynamics"]["environment"][field] = bad;
            assert!(checked(&candidate.to_string()).is_err(), "{field}");
        }
    }
}

#[test]
fn frame_local_lights_validate_kind_reach_radiance_and_spot_direction() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["lights"] = json!([
        {"at": [1, 2, 5], "radiance": [3, 2, 1], "reach": 16},
        {"at": [4, 5, 6], "radiance": [4, 3, 2], "reach": 20, "kind": "downlight"},
        {"at": [0, 0, 3], "radiance": [6, 5, 4], "reach": 24, "kind": "spot", "direction": [1, 0, -0.2]},
        {"at": [0, 0, 3], "radiance": [6, 5, 4], "reach": 24, "kind": "spot", "direction": [1, 0, 0], "castShadow": true}
    ]);
    checked(&frame.to_string()).unwrap();
    let input: FrameInput = serde_json::from_value(frame.clone()).unwrap();
    let casts: Vec<_> = input.dynamics.unwrap().lights.iter().map(|l| l.cast_shadow).collect();
    assert_eq!(casts, [false, false, false, true], "shadows are opt-in");

    for invalid in [
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 0}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": -5}]),
        json!([{"at": [0, 0, 1], "radiance": [9, 1, 1], "reach": 10}]),
        json!([{"at": [0, 0, 1], "radiance": [-0.1, 1, 1], "reach": 10}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "spot"}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "spot", "direction": [0, 0, 0]}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "laser"}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "castShadow": true}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "downlight", "castShadow": true}]),
        json!([{"at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "spot", "direction": [1, 0, 0], "castShadow": 1}]),
        json!(null),
        json!([[0, 0, 1], [1, 1, 1], 10]),
    ] {
        frame["dynamics"]["lights"] = invalid;
        assert!(checked(&frame.to_string()).is_err());
    }
}

#[test]
fn spot_direction_must_have_a_finite_squared_length() {
    use serde_json::{json, Value};
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"]["lights"] = json!([{
        "at": [0, 0, 1], "radiance": [1, 1, 1], "reach": 10, "kind": "spot",
        "direction": [1e30, 0, 0], "castShadow": true
    }]);
    assert_eq!(checked(&frame.to_string()).unwrap_err(), "invalid local light");
}

fn physical() -> serde_json::Value {
    use serde_json::json;
    let mut frame: serde_json::Value = serde_json::from_str(BASE).unwrap();
    frame["dynamics"] = json!({
        "version":2, "signals":{}, "effects":{"sky":1},
        "environment":{
            "sunAzimuth":1.5, "sunElevation":0.35, "daylight":1, "night":0, "wetness":0.2,
            "medium":{
                "quality":"volume", "seed":45, "sampleIndex":10, "timeS":123.456, "reset":true,
                "direct":0.1, "diffuse":1.25, "air":{"groundAlbedo":0.25},
                "windEN":[3,4], "mistOffsetEN":[-15.0,17.5], "rainRate":0.000002, "snowWaterRate":0.000001, "snowCover":0.4,
                "totalCover":0.7,
                "layers":[
                    {"kind":"cumulus","cover":0.6,"baseZ":650,"topZ":1400,"tau":5,"offsetEN":[12345678.125,-24]},
                    {"kind":"sheet","cover":0.4,"baseZ":1800,"topZ":2000,"tau":1},
                    {"kind":"cirrus","cover":0.1,"baseZ":5000,"topZ":5200,"tau":0.3}
                ],
                "mist":[
                    {"baseZ":22,"scaleM":60,"sigmaPerM":0.0045,"haze":0.02},
                    {"baseZ":2,"scaleM":7,"sigmaPerM":0.0015,"terrain":true}
                ]
            }
        }
    });
    frame
}

#[test]
fn city_lights_use_the_same_optional_settings_in_both_weather_versions() {
    use map3d_engine::{CityQuality, RenderEffects};
    use serde_json::{json, Value};
    assert!(serde_json::to_value(RenderEffects::default()).unwrap().get("cityLights").is_none());
    let defaults: RenderEffects = serde_json::from_value(json!({"cityLights": {}})).unwrap();
    let city = defaults.city_lights.unwrap();
    assert_eq!((city.quality, city.outside_lm_per_m2), (CityQuality::High, 0.));
    for mut frame in [serde_json::from_str::<Value>(DYNAMIC).unwrap(), physical()] {
        let city = json!({"quality":"medium", "outsideLmPerM2":0.25, "color":[1.0, 0.5, 0.25]});
        frame["dynamics"]["effects"]["cityLights"] = city.clone();
        checked(&frame.to_string()).unwrap();
        let read: FrameInput = serde_json::from_value(frame.clone()).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap()["dynamics"]["effects"]["cityLights"], city);
        for bad in [json!(false), Value::Null, json!([]), json!({"outsideLmPerM2":-0.1}),
            json!({"outsideLmPerM2":10.01}), json!({"color":[0,0,0]}), json!({"color":[1,1,1.1]}),
            json!({"quality":"ultra"}), json!({"unknown":1})] {
            frame["dynamics"]["effects"]["cityLights"] = bad;
            assert!(checked(&frame.to_string()).is_err(), "{frame}");
        }
    }
}

#[test]
fn physical_snapshot_round_trips_without_serializing_legacy_response() {
    use map3d_engine::{Medium, WeatherQuality};
    let mut input = physical();
    let frame: FrameInput = serde_json::from_value(input.clone()).unwrap();
    checked(&input.to_string()).unwrap();
    let data = frame.dynamics.as_ref().unwrap();
    let medium = data.medium().unwrap();
    assert_eq!(medium.quality, WeatherQuality::Volume);
    assert_eq!(medium.layers[0].offset_en, [12345678.125, -24.]);
    let e = data.environment.as_ref().unwrap();
    let a = e.atmosphere.as_ref().unwrap();
    assert_eq!((a.sun_scale, a.fog, a.wind, a.snow_cover), (1., 0., 0.25, 0.4));
    assert!(e.snow > e.rain && e.rain > 0.);
    let output = serde_json::to_string(&frame).unwrap();
    for field in ["rain", "snow", "clouds", "cloudDepth", "atmosphere", "heightFog", "fogGlow", "volumetrics"] {
        assert!(!output.contains(&format!(r#""{field}":"#)));
    }
    let copy: FrameInput = serde_json::from_str(&output).unwrap();
    assert_eq!(copy.dynamics.unwrap().medium(), Some(medium));
    input["dynamics"]["environment"]["medium"] = serde_json::json!({});
    let plain: FrameInput = serde_json::from_value(input).unwrap();
    assert_eq!(plain.dynamics.unwrap().medium(), Some(&Medium::default()));
}

#[test]
fn physical_wire_rejects_mixed_versions_wrong_units_and_bad_layers() {
    use serde_json::{json, Value};
    let mut frame = physical();
    for (field, value) in [
        ("rain", json!(0)), ("snow", json!(0)), ("clouds", json!({})),
        ("heightFog", json!({"base":0,"scale":5})),
        ("atmosphere", json!({"fog":0,"wind":0,"sunScale":1,"snowCover":0})),
    ] {
        let mut candidate = frame.clone();
        candidate["dynamics"]["environment"][field] = value;
        assert!(checked(&candidate.to_string()).is_err(), "{field}");
    }
    for field in ["clouds", "cloudDepth", "fogGlow", "volumetrics"] {
        let mut candidate = frame.clone();
        candidate["dynamics"]["effects"][field] = if field == "volumetrics" { json!({}) } else { json!(0) };
        assert!(checked(&candidate.to_string()).unwrap_err().contains("legacy weather"), "{field}");
    }
    for (path, value) in [
        ("/air", Value::Null), ("/air", json!([])), ("/air", json!({"aerosolPerKm":1})),
        ("/air", json!({"molecularPerM":[0,0,-1]})), ("/air", json!({"aerosolAlbedo":1.01})),
        ("/air", json!({"planetRadiusM":0})), ("/quality", json!("ultra")),
        ("/seed", json!(-1)), ("/sampleIndex", json!(1.5)), ("/timeS", json!(-1)),
        ("/direct", json!(-1)), ("/diffuse", json!(-1)), ("/windEN", json!([0])),
        ("/mistOffsetEN", json!([1e13,0])), ("/mistOffsetEN", json!([0,null])),
        ("/totalCover", json!(0.2)), ("/rainRate", json!(8)), ("/snowWaterRate", json!(-1)),
        ("/snowCover", json!(5)), ("/layers/0/baseZ", json!(1400)), ("/layers/0/tau", json!(-1)),
        ("/layers/0/offsetEN", json!([0,null])), ("/layers/0/kind", json!("closed")),
        ("/layers/1/baseZ", json!(1200)), ("/layers/1/kind", json!("cumulus")),
        ("/layers/2/cover", json!(1.5)), ("/mist/0/scaleM", json!(0)),
        ("/mist/0/haze", json!(2)), ("/mist/0/sigmaPerM", json!(-0.2)),
    ] {
        let mut candidate = frame.clone();
        *candidate["dynamics"]["environment"]["medium"].pointer_mut(path).unwrap() = value;
        assert!(checked(&candidate.to_string()).is_err(), "{path}");
    }
    frame["dynamics"]["version"] = json!(1);
    assert!(checked(&frame.to_string()).is_err());
}

#[test]
fn weather_lists_stop_before_decoding_excess_items() {
    use map3d_engine::Medium;
    use serde_json::json;
    let input = physical();
    let snapshot = &input["dynamics"]["environment"]["medium"];
    let medium: Medium = serde_json::from_value(snapshot.clone()).unwrap();
    assert!(medium.valid());
    for (field, max) in [("mist", 2), ("layers", 3)] {
        let mut snapshot = snapshot.clone();
        let entries = snapshot[field].as_array_mut().unwrap();
        assert_eq!(entries.len(), max);
        entries.push(json!(null));
        let error = serde_json::from_str::<Medium>(&snapshot.to_string()).unwrap_err();
        assert!(error.to_string().contains(&format!("at most {max} weather layers")), "{error}");
        for bad in [json!(null), json!({}), json!([[]]), json!([null])] {
            snapshot[field] = bad;
            assert!(serde_json::from_value::<Medium>(snapshot.clone()).is_err(), "{field}");
        }
    }
    let mut extra = medium.clone();
    extra.mist.push(extra.mist[0].clone());
    assert!(!extra.valid());
    let mut extra = medium;
    let mut high = extra.layers[2].clone();
    high.base_z = 7000.;
    high.top_z = 8000.;
    extra.layers.push(high);
    assert!(!extra.valid());
}

#[test]
fn cloud_thickness_has_a_physical_minimum() {
    use map3d_engine::Medium;
    use serde_json::json;
    for (base, top, valid) in [
        (0., 1e-37, false), (0., 0.099, false), (0., 0.1, true),
        (650., 650.1, true), (99999.9, 100000., true), (99999.95, 100000., false),
    ] {
        let medium: Medium = serde_json::from_value(json!({
            "layers":[{"kind":"cumulus","cover":0.5,"baseZ":base,"topZ":top,"tau":5}]
        })).unwrap();
        assert_eq!(medium.valid(), valid, "{base}..{top}");
    }
}

#[test]
fn native_medium_cannot_hide_nonfinite_values() {
    let (frame, data) = serde_json::from_value::<FrameInput>(physical()).unwrap().into_parts();
    let mut data = data.unwrap();
    data.medium.as_mut().unwrap().layers[0].offset_en[0] = f64::NAN;
    assert_eq!(validate_frame(&frame, Some(&data)).unwrap_err(), "invalid physical medium");
}

#[test]
fn native_medium_replacement_updates_response_and_rejects_stale_snow() {
    use map3d_engine::{FrameDynamics, Medium};
    let (frame, data) = serde_json::from_str::<FrameInput>(DYNAMIC).unwrap().into_parts();
    let mut data = data.unwrap();
    let mut cold = Medium { snow_cover: 0.8, ..Default::default() };
    assert!(FrameDynamics::default().set_medium(cold.clone()).is_err());
    data.set_medium(cold.clone()).unwrap();
    validate_frame(&frame, Some(&data)).unwrap();
    assert_eq!(data.version, 2);
    assert_eq!(data.environment.as_ref().unwrap().rain, 0.);
    data.environment.as_mut().unwrap().snow = 0.3;
    assert_eq!(validate_frame(&frame, Some(&data)).unwrap_err(), "inconsistent physical environment");
    cold.snow_water_rate = 0.000002;
    data.set_medium(cold).unwrap();
    assert!(data.environment.as_ref().unwrap().snow > 0.);
    validate_frame(&frame, Some(&data)).unwrap();
}
