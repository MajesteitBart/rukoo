//! Embed the runtime manifests used to verify the libraries shipped with Voice.
//! Packaging can supply local manifests to check an unpublished build.

use std::{env, fs, path::PathBuf};

fn embed(name: &str, override_var: &str, output: &str) {
    println!("cargo:rerun-if-env-changed={override_var}");
    let source = env::var_os(override_var)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../../nemo-runtime").join(name));
    println!("cargo:rerun-if-changed={}", source.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR")).join(output);
    fs::copy(&source, &out)
        .unwrap_or_else(|e| panic!("copy {} to {}: {e}", source.display(), out.display()));
}

fn main() {
    let macos = env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    let cpu = if macos {
        "manifest-macos.json"
    } else {
        "manifest.json"
    };
    embed(cpu, "RUKOO_VOICE_NEMO_MANIFEST", "nemo-runtime.json");
    if !macos {
        embed(
            "manifest-vulkan.json",
            "RUKOO_VOICE_NEMO_VULKAN_MANIFEST",
            "nemo-runtime-vulkan.json",
        );
    }
}
