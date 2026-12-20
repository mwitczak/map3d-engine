use crate::{gpu, Result};
use wgpu::{Extent3d, SurfaceError};

pub(crate) fn size(width: u32, height: u32) -> Result<Option<Extent3d>> {
    if width == 0 || height == 0 { return Ok(None); }
    gpu::extent(width, height).map(Some)
}

// A skipped frame is never a successful presentation. Bound recovery to one retry.
pub(crate) fn acquire<T>(
    mut next: impl FnMut() -> std::result::Result<T, SurfaceError>,
    mut configure: impl FnMut(),
) -> Result<Option<T>> {
    use SurfaceError::*;
    for _ in 0..2 {
        match next() {
            Ok(value) => return Ok(Some(value)),
            Err(Timeout) => return Ok(None),
            Err(Lost | Outdated) => configure(),
            Err(OutOfMemory) => return Err("GPU surface out of memory".into()),
            Err(Other) => return Err("GPU surface acquisition failed".into()),
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use SurfaceError::*;

    #[test]
    fn suspend_only_the_canvas_and_resume_at_its_current_size() {
        for (w, h) in [(0, 0), (0, 8), (8, 0)] {
            assert_eq!(size(w, h).unwrap(), None);
            assert!(gpu::extent(w, h).is_err());
        }
        assert_eq!(size(100, 8).unwrap(), Some(gpu::extent(100, 8).unwrap()));
        assert!(size(8193, 10).is_err());
    }

    #[test]
    fn retry_lost_and_outdated_once_but_never_spin_or_hide_fatal_errors() {
        for error in [Lost, Outdated] {
            let mut steps = [Err(error), Ok(42)].into_iter();
            let mut resets = 0;
            assert_eq!(acquire(|| steps.next().unwrap(), || resets += 1).unwrap(), Some(42));
            assert_eq!(resets, 1);
        }
        let mut steps = [Err::<(), _>(Lost), Err(Outdated)].into_iter();
        assert_eq!(acquire(|| steps.next().unwrap(), || {}).unwrap(), None);
        assert_eq!(acquire(|| Err::<(), _>(Timeout), || panic!()).unwrap(), None);
        for error in [OutOfMemory, Other] {
            assert!(acquire(|| Err::<(), _>(error.clone()), || panic!()).is_err());
        }
    }
}
