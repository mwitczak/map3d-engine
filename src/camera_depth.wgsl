fn cameraSample(image: texture_depth_2d, pixel: vec2i, index: i32) -> f32 {
    return textureLoad(image, pixel, index);
}
