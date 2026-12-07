//! Where the NeMo-Speech.cpp runtime is, in a fixed order: a development copy's
//! `RUKOO_VOICE_NEMO_DIR`, Voice's own `nemo_speech\` checked against the committed manifest (in a
//! macOS bundle `Contents/Resources/nemo_speech/`), then the installed Ownkey's copy when its files
//! match Ownkey's known hashes. Voice never writes in any of them; macOS has no Ownkey to fall back on.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::api::{RUNTIME_FOLDER, VULKAN_RUNTIME_FOLDER};
use crate::local::{is_link, sha256_file};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeLocation {
    Voice,
    Ownkey,
    Dev,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub dir: PathBuf,
    /// A separately verified Windows Vulkan runtime next to the CPU runtime.
    pub gpu_dir: Option<PathBuf>,
    pub location: RuntimeLocation,
    /// The NeMo-Speech.cpp commit as its 7-character short hash; empty for a dev folder that doesn't say.
    pub commit: String,
}

impl RuntimeInfo {
    /// Folders besides `dir` the worker searches for the runtime's own imports: for Ownkey's copy,
    /// its C runtime one folder up, which the DLL search wouldn't find without a system copy.
    pub fn dll_dirs(&self) -> Vec<PathBuf> {
        match self.location {
            RuntimeLocation::Ownkey => self.dir.parent().map(Path::to_path_buf).into_iter().collect(),
            RuntimeLocation::Voice | RuntimeLocation::Dev => Vec::new(),
        }
    }

    /// The Vulkan sibling when there is one, else this runtime.
    pub fn gpu_runtime(&self) -> Self {
        Self { dir: self.gpu_dir.clone().unwrap_or_else(|| self.dir.clone()), gpu_dir: None, ..self.clone() }
    }

    /// This runtime without its Vulkan sibling.
    pub fn cpu_runtime(&self) -> Self {
        Self { gpu_dir: None, ..self.clone() }
    }

    /// Whether this runtime folder, or its Vulkan sibling, carries a GPU backend library.
    pub fn has_gpu_backend(&self) -> bool {
        #[cfg(windows)]
        let backend = Some("ggml-vulkan.dll");
        #[cfg(target_os = "macos")]
        let backend = Some("libggml-metal.dylib");
        #[cfg(not(any(windows, target_os = "macos")))]
        let backend = None::<&str>;
        backend.is_some_and(|backend| self.gpu_dir.iter().chain([&self.dir]).any(|dir| dir.join(backend).is_file()))
    }
}

/// voice/nemo-runtime/manifest.json, copied by build.rs, or the manifest a test package names
/// (`package.ps1 -RuntimeManifest`).
const MANIFEST: &str = include_str!(concat!(env!("OUT_DIR"), "/nemo-runtime.json"));

/// voice/nemo-runtime/manifest-vulkan.json, or the one `package.ps1 -VulkanRuntimeManifest` names.
/// macOS has no Vulkan runtime.
#[cfg(not(target_os = "macos"))]
const VULKAN_MANIFEST: &str = include_str!(concat!(env!("OUT_DIR"), "/nemo-runtime-vulkan.json"));
#[cfg(target_os = "macos")]
const VULKAN_MANIFEST: &str = "{}";

fn vulkan_manifest() -> &'static Manifest {
    static PARSED: OnceLock<Manifest> = OnceLock::new();
    PARSED.get_or_init(|| serde_json::from_str(VULKAN_MANIFEST).unwrap_or_default())
}

/// The five DLLs of every runtime folder. The worker loads the first; it loads the others.
#[cfg(not(target_os = "macos"))]
const RUNTIME_DLLS: [&str; 5] =
    ["nemo_speech_asr_c.dll", "nemo_speech_asr.dll", "ggml.dll", "ggml-base.dll", "ggml-cpu.dll"];

/// The six dylibs of every macOS runtime folder, the C ABI first. libc++, libSystem and
/// Accelerate come with macOS.
#[cfg(target_os = "macos")]
const RUNTIME_DLLS: [&str; 6] = [
    "libnemo_speech_asr_c.dylib",
    "libnemo_speech_asr.dylib",
    "libggml.dylib",
    "libggml-base.dylib",
    "libggml-cpu.dylib",
    "libggml-blas.dylib",
];

/// The NeMo-Speech.cpp commit of Ownkey's runtime: the same one Voice builds.
const OWNKEY_COMMIT: &str = "97a15afa5caa9bce5baaa86c1184103877af4101";

/// The installed Ownkey's build of that commit (2026-10-02): size and SHA-256 per DLL, from its
/// `runtime.json`.
const OWNKEY_RUNTIME: [(&str, u64, &str); 5] = [
    ("nemo_speech_asr_c.dll", 56_320, "c45eeb7c158d40f1b523b6a306376ad06a339b7a0ec53722fb0a5790dbffd51d"),
    ("nemo_speech_asr.dll", 4_195_840, "68da916f37fe8b1bcc051c6e9d161ce7bcfb822fe5ecdbe8a559d59146e6eaf0"),
    ("ggml.dll", 67_072, "e7fbe5d6eb20ae2a5056af4050016ad9a487b7fa8f2590657a0f3942a98210c5"),
    ("ggml-base.dll", 623_616, "86ce9be60062561491c4febbec02b5664d84eb7a100c5f55f75f374fa99eb2dc"),
    ("ggml-cpu.dll", 786_432, "aaecc8a7984d92ca5ec1d3a15a54fcb371e15fb912626d2d31e8bb86cc9e415c"),
];

/// The Visual C++ runtime in that Ownkey install's `_internal\`, one folder above its runtime
/// (msvcp140 14.51.36247.0, vcruntime140 and vcruntime140_1 14.44.35211.0). The worker searches
/// that folder for the DLLs' imports, so an unknown copy there would run in the worker.
const OWNKEY_CRT: [(&str, u64, &str); 3] = [
    ("msvcp140.dll", 643_512, "7c26614e1d733892c2deac7e245ce115504b1d80592dd0a01b08e3e5a55f89ca"),
    ("vcruntime140.dll", 124_544, "d5e4d9a3e835fa679450145d6a7d94e36573a509317111904d9b3712c30d9066"),
    ("vcruntime140_1.dll", 49_792, "1f2d41c4aa5db0bc33ebf7b66d72943a817d7ce6cbe880502a9403823633093f"),
];

/// The parts of the manifest the lookup reads. Until the runtime is published `files` is empty,
/// and then Voice's own copy never verifies.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
pub(crate) struct Manifest {
    #[serde(default)]
    pub format: u64,
    #[serde(default)]
    pub commit: String,
    #[serde(default)]
    pub files: Option<Vec<ManifestFile>>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct ManifestFile {
    /// Relative to the runtime folder, with `/` between parts.
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

impl Manifest {
    pub(crate) fn files(&self) -> &[ManifestFile] {
        self.files.as_deref().unwrap_or_default()
    }
}

/// The compiled-in manifest. A manifest Voice can't read verifies nothing.
pub(crate) fn manifest() -> &'static Manifest {
    static PARSED: OnceLock<Manifest> = OnceLock::new();
    PARSED.get_or_init(|| serde_json::from_str(MANIFEST).unwrap_or_default())
}

/// The lookup: `dev` is a development folder (already gated on development mode), `ownkey`
/// Ownkey's runtime folder.
pub(crate) fn locate_in(
    exe_dir: &Path,
    dev: Option<&Path>,
    ownkey: Option<&Path>,
    manifest: &Manifest,
) -> Option<RuntimeInfo> {
    locate_with_manifests(exe_dir, dev, ownkey, manifest, vulkan_manifest())
}

/// `locate_in` with the Vulkan manifest as an input too.
fn locate_with_manifests(
    exe_dir: &Path,
    dev: Option<&Path>,
    ownkey: Option<&Path>,
    manifest: &Manifest,
    vulkan: &Manifest,
) -> Option<RuntimeInfo> {
    // A development folder needs the runtime's libraries; its hashes aren't checked.
    let present = |dir: &&Path| RUNTIME_DLLS.iter().all(|name| fs::metadata(dir.join(name)).is_ok_and(|m| m.is_file()));
    if let Some(dir) = dev.filter(present) {
        let commit = dev_commit(dir);
        return Some(RuntimeInfo { dir: dir.to_path_buf(), gpu_dir: None, location: RuntimeLocation::Dev, commit });
    }
    let own = |dir: PathBuf, gpu_dir: Option<PathBuf>| RuntimeInfo {
        dir,
        gpu_dir,
        location: RuntimeLocation::Voice,
        commit: short_commit(&manifest.commit),
    };
    // A macOS bundle keeps it in `Contents/Resources`, where codesign reads the licences and
    // `runtime.json` as plain files; an unbundled build keeps it next to its exe.
    #[cfg(target_os = "macos")]
    if let Some(dir) = exe_dir.parent().map(|contents| contents.join("Resources").join(RUNTIME_FOLDER)) {
        if verify_voice(&dir, manifest) {
            return Some(own(dir, None));
        }
    }
    let dir = exe_dir.join(RUNTIME_FOLDER);
    if verify_voice(&dir, manifest) {
        // The Vulkan sibling counts only when its own manifest pins the Vulkan backend and every
        // file it pins matches.
        let gpu = exe_dir.join(VULKAN_RUNTIME_FOLDER);
        let pinned = vulkan.files().iter().any(|file| file.path == "ggml-vulkan.dll");
        return Some(own(dir, (pinned && verify_voice(&gpu, vulkan)).then_some(gpu)));
    }
    // Ownkey's copy: its five DLLs and, one folder up, the C runtime they import.
    let ownkey = ownkey.filter(|dir| {
        verify_known(dir, &OWNKEY_RUNTIME) && dir.parent().is_some_and(|up| verify_known(up, &OWNKEY_CRT))
    })?;
    Some(RuntimeInfo {
        dir: ownkey.to_path_buf(),
        gpu_dir: None,
        location: RuntimeLocation::Ownkey,
        commit: short_commit(OWNKEY_COMMIT),
    })
}

fn short_commit(commit: &str) -> String {
    commit.trim().chars().take(7).collect()
}

/// The commit a development folder's `runtime.json` names, if any.
fn dev_commit(dir: &Path) -> String {
    fs::read(dir.join("runtime.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| value.get("commit")?.as_str().map(short_commit))
        .unwrap_or_default()
}

/// Voice's own copy: every file of the manifest, at its size and hash. An empty manifest, one of
/// another format, or a folder that is a link never verifies.
fn verify_voice(dir: &Path, manifest: &Manifest) -> bool {
    let files = manifest.files();
    manifest.format == 1
        && !files.is_empty()
        && !is_link(dir)
        && files
            .iter()
            .all(|file| relative(&file.path).is_some_and(|path| file_matches(&dir.join(path), file.size, &file.sha256)))
}

fn verify_known(dir: &Path, known: &[(&str, u64, &str)]) -> bool {
    !is_link(dir) && known.iter().all(|(name, size, sha256)| file_matches(&dir.join(name), *size, sha256))
}

/// A manifest path as a relative path, refusing anything that could leave the folder.
fn relative(path: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = path.split('/').collect();
    let unsafe_part = |part: &&str| part.is_empty() || *part == "." || *part == ".." || part.contains(['\\', ':']);
    if parts.iter().any(unsafe_part) {
        return None;
    }
    Some(parts.iter().collect())
}

struct Hashed {
    path: PathBuf,
    size: u64,
    modified: Option<SystemTime>,
    sha256: String,
}

/// Hashes already computed in this process. Settings asks on every refresh, and Ownkey's runtime
/// alone is 5.7 MB.
static HASHES: Mutex<Vec<Hashed>> = Mutex::new(Vec::new());

/// A regular file (not a link) with this size and SHA-256.
fn file_matches(path: &Path, size: u64, sha256: &str) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if !meta.file_type().is_file() || meta.len() != size {
        return false;
    }
    let modified = meta.modified().ok();
    let cached = HASHES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|hashed| hashed.path == path && hashed.size == size && hashed.modified == modified)
        .map(|hashed| hashed.sha256.clone());
    let actual = match cached {
        Some(actual) => actual,
        None => {
            let Ok(actual) = sha256_file(path, &AtomicBool::new(false)) else {
                return false;
            };
            let mut hashes = HASHES.lock().unwrap_or_else(PoisonError::into_inner);
            hashes.retain(|hashed| hashed.path != path);
            hashes.push(Hashed { path: path.to_path_buf(), size, modified, sha256: actual.clone() });
            actual
        }
    };
    actual.eq_ignore_ascii_case(sha256.trim())
}

#[cfg(test)]
#[rustfmt::skip]
#[path = "../../../../test-support/tempdir.rs"]
mod runtime_test_dir;

#[cfg(test)]
mod tests {
    use super::runtime_test_dir::TempDir;
    use super::*;

    fn sha(path: &Path) -> String {
        sha256_file(path, &AtomicBool::new(false)).unwrap()
    }

    /// A runtime folder with the libraries and a licence, plus the manifest that pins it.
    fn runtime_folder(dir: &Path) -> Manifest {
        fs::create_dir_all(dir.join("licenses")).unwrap();
        let files = RUNTIME_DLLS.iter().chain(&["licenses/LICENSE"]).enumerate().map(|(i, name)| {
            let path = dir.join(relative(name).unwrap());
            fs::write(&path, format!("fake file {i}: {name}")).unwrap();
            ManifestFile { path: name.to_string(), size: fs::metadata(&path).unwrap().len(), sha256: sha(&path) }
        });
        Manifest { format: 1, commit: OWNKEY_COMMIT.into(), files: Some(files.collect()) }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn windows_manifests_pin_the_same_source_commit() {
        let parse = |text| serde_json::from_str::<Manifest>(text).unwrap();
        let cpu = parse(include_str!("../../../../nemo-runtime/manifest.json"));
        let gpu = parse(include_str!("../../../../nemo-runtime/manifest-vulkan.json"));
        assert_eq!(gpu.format, 1);
        assert_eq!(gpu.commit, cpu.commit);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn only_a_verified_vulkan_sibling_is_selected() {
        let temp = TempDir::new("runtime-dual");
        let (cpu, gpu) = (temp.path().join(RUNTIME_FOLDER), temp.path().join(VULKAN_RUNTIME_FOLDER));
        let cpu_manifest = runtime_folder(&cpu);
        let lookup = |vulkan: &Manifest| {
            let found = locate_with_manifests(temp.path(), None, None, &cpu_manifest, vulkan).unwrap();
            assert_eq!(found.dir, cpu);
            found
        };
        let mut pinned = runtime_folder(&gpu);
        let dll = gpu.join("ggml-vulkan.dll");
        fs::write(&dll, b"gpu").unwrap();
        assert_eq!(lookup(&Manifest::default()).gpu_dir, None);
        assert_eq!(lookup(&pinned).gpu_dir, None); // Unlisted backend.
        pinned.files.as_mut().unwrap().push(ManifestFile {
            path: "ggml-vulkan.dll".into(),
            size: 3,
            sha256: sha(&dll),
        });
        let both = lookup(&pinned);
        assert_eq!(both.gpu_dir.as_ref(), Some(&gpu));
        assert_eq!(both.has_gpu_backend(), cfg!(windows));
        assert_eq!(both.gpu_runtime().dir, gpu);
        assert_eq!(both.cpu_runtime().dir, cpu);
        fs::write(&dll, b"changed").unwrap();
        assert_eq!(lookup(&pinned).gpu_dir, None);
        fs::remove_dir_all(&gpu).unwrap();
        assert_eq!(lookup(&pinned).gpu_dir, None);
    }
}
