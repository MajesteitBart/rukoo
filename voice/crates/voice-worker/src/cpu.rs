//! The processor features the portable NeMo-Speech.cpp builds need. Windows on x86-64: ggml's AVX2 baseline, which
//! under MSVC also turns on FMA and F16C, plus BMI2 by hand. macOS on Apple Silicon: ARMv8.2-A with the dot-product
//! instructions and FP16 arithmetic, which every Apple Silicon CPU has, and NEON, part of the arm64 baseline.
//! A runtime loaded on a processor without its baseline crashes instead of returning an error, so the worker checks
//! before it loads anything, and voice-core before it starts the worker.

use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct CpuFeatures {
    /// The Windows build's baseline.
    pub avx2: bool,
    pub fma: bool,
    pub f16c: bool,
    pub bmi2: bool,
    /// The macOS build's baseline, serialized on Apple Silicon only so the ping reply keeps its four flags elsewhere.
    #[cfg_attr(not(all(target_os = "macos", target_arch = "aarch64")), serde(skip))]
    pub neon: bool,
    #[cfg_attr(not(all(target_os = "macos", target_arch = "aarch64")), serde(skip))]
    pub dotprod: bool,
    #[cfg_attr(not(all(target_os = "macos", target_arch = "aarch64")), serde(skip))]
    pub fp16: bool,
}

/// The features the build for this platform needs, in the order they are reported.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const REQUIRED: [&str; 3] = ["neon", "dotprod", "fp16"];
#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
const REQUIRED: [&str; 4] = ["avx2", "fma", "f16c", "bmi2"];

/// This processor's features for this platform's build; another platform's are false.
pub fn detect() -> CpuFeatures {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        CpuFeatures {
            neon: true,
            dotprod: arm_feature("hw.optional.arm.FEAT_DotProd"),
            fp16: arm_feature("hw.optional.arm.FEAT_FP16"),
            ..CpuFeatures::default()
        }
    }
    #[cfg(target_arch = "x86_64")]
    {
        CpuFeatures {
            avx2: std::arch::is_x86_feature_detected!("avx2"),
            fma: std::arch::is_x86_feature_detected!("fma"),
            f16c: std::arch::is_x86_feature_detected!("f16c"),
            bmi2: std::arch::is_x86_feature_detected!("bmi2"),
            ..CpuFeatures::default()
        }
    }
    #[cfg(not(any(target_arch = "x86_64", all(target_os = "macos", target_arch = "aarch64"))))]
    {
        CpuFeatures::default()
    }
}

/// An Apple Silicon CPU feature as `sysctl` reports it. A key this macOS doesn't know is a Mac that can't answer
/// rather than one without the feature: every Apple Silicon Mac has both.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn arm_feature(name: &str) -> bool {
    let name = std::ffi::CString::new(name).expect("a sysctl name has no NUL");
    let mut value: i32 = 0;
    let mut size = std::mem::size_of::<i32>();
    let status = unsafe {
        libc::sysctlbyname(name.as_ptr(), (&mut value as *mut i32).cast(), &mut size, std::ptr::null_mut(), 0)
    };
    status != 0 || value != 0
}

impl CpuFeatures {
    /// The names of the missing features among `required`, in the order given, so either build's baseline can be
    /// checked on any machine.
    pub fn missing_among(&self, required: &[&'static str]) -> Vec<&'static str> {
        let has = |name: &str| match name {
            "avx2" => self.avx2,
            "fma" => self.fma,
            "f16c" => self.f16c,
            "bmi2" => self.bmi2,
            "neon" => self.neon,
            "dotprod" => self.dotprod,
            "fp16" => self.fp16,
            _ => false,
        };
        required.iter().copied().filter(|name| !has(name)).collect()
    }

    /// The missing features of this platform's build, in a fixed order; empty when the runtime can run.
    pub fn missing(&self) -> Vec<&'static str> {
        self.missing_among(&REQUIRED)
    }

    /// The message for a processor that can't run the runtime, or `None` when it can.
    pub fn refusal(&self) -> Option<String> {
        Self::refusal_of(&self.missing())
    }

    fn refusal_of(missing: &[&str]) -> Option<String> {
        let list = match missing {
            [] => return None,
            [one] => (*one).to_owned(),
            [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
        };
        Some(format!("This processor lacks {list}."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: CpuFeatures =
        CpuFeatures { avx2: true, fma: true, f16c: true, bmi2: true, neon: true, dotprod: true, fp16: true };

    #[test]
    fn both_builds_report_missing_flags_in_order() {
        let x86 = ["avx2", "fma", "f16c", "bmi2"];
        let arm = ["neon", "dotprod", "fp16"];
        let partial = CpuFeatures { f16c: true, bmi2: true, neon: true, fp16: true, ..CpuFeatures::default() };
        for (required, missing) in [(&x86[..], &["avx2", "fma"][..]), (&arm[..], &["dotprod"][..])] {
            assert_eq!(partial.missing_among(required), missing);
            assert_eq!(CpuFeatures::default().missing_among(required), required);
            assert!(ALL.missing_among(required).is_empty());
        }
        assert_eq!(CpuFeatures::default().missing(), REQUIRED);
        assert_eq!(ALL.refusal(), None);
        for (names, expected) in [
            (&[][..], None),
            (&["bmi2"][..], Some("This processor lacks bmi2.")),
            (&["dotprod"][..], Some("This processor lacks dotprod.")),
            (&["avx2", "fma"][..], Some("This processor lacks avx2 and fma.")),
            (&x86[..], Some("This processor lacks avx2, fma, f16c and bmi2.")),
            (&arm[..], Some("This processor lacks neon, dotprod and fp16.")),
        ] {
            assert_eq!(CpuFeatures::refusal_of(names).as_deref(), expected);
        }
    }

    #[test]
    fn settings_and_worker_ping_expose_the_platform_flags() {
        let value = serde_json::to_value(ALL).unwrap();
        let arm = cfg!(all(target_os = "macos", target_arch = "aarch64"));
        assert_eq!(value.as_object().unwrap().len(), if arm { 7 } else { 4 });
        for name in ["avx2", "fma", "f16c", "bmi2"] {
            assert_eq!(value[name], true, "{name}");
        }
        for name in ["neon", "dotprod", "fp16"] {
            assert_eq!(value.get(name).and_then(serde_json::Value::as_bool), arm.then_some(true), "{name}");
        }
    }

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn detection_agrees_with_the_standard_library() {
        let detected = detect();
        assert_eq!(detected.avx2, std::arch::is_x86_feature_detected!("avx2"));
        assert_eq!(detected.bmi2, std::arch::is_x86_feature_detected!("bmi2"));
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    #[test]
    fn apple_silicon_meets_its_baseline() {
        let cpu = detect();
        assert!(cpu.neon && !cpu.avx2);
        assert_eq!(cpu.dotprod, arm_feature("hw.optional.arm.FEAT_DotProd"));
        assert_eq!(cpu.fp16, arm_feature("hw.optional.arm.FEAT_FP16"));
        assert_eq!(cpu.refusal(), None);
    }
}
