//! Media Foundation, loaded at run time: the `windows` crate imports its free functions from mfplat.dll and
//! mfreadwrite.dll at load time, and an exe with such an import doesn't start on a Windows N edition without the
//! Media Feature Pack, costing the frames too. Nothing else names these functions (`clippy.toml`).

use std::ffi::c_void;
use std::mem::transmute_copy;
use std::sync::OnceLock;

use windows::core::{s, w, Interface, BOOL, GUID, HRESULT, HSTRING, PCSTR, PCWSTR, PWSTR};
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Media::MediaFoundation::{
    IMFActivate, IMFAttributes, IMFByteStream, IMFDXGIDeviceManager, IMFMediaBuffer, IMFMediaType, IMFSample,
    IMFSinkWriter, IMFSourceReader, MFSTARTUP_FULL, MFT_REGISTER_TYPE_INFO, MF_FILE_ACCESSMODE, MF_FILE_FLAGS,
    MF_FILE_OPENMODE, MF_VERSION,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

type Out = *mut *mut c_void;
type TEnumEx = unsafe extern "system" fn(
    GUID,
    u32,
    *const MFT_REGISTER_TYPE_INFO,
    *const MFT_REGISTER_TYPE_INFO,
    *mut Out,
    *mut u32,
) -> HRESULT;
type CreateFile =
    unsafe extern "system" fn(MF_FILE_ACCESSMODE, MF_FILE_OPENMODE, MF_FILE_FLAGS, PCWSTR, Out) -> HRESULT;

/// The Media Foundation functions the screen process calls; `MFStartup` has run once `load` returns it.
pub struct Mf {
    shutdown: unsafe extern "system" fn() -> HRESULT,
    create_attributes: unsafe extern "system" fn(Out, u32) -> HRESULT,
    create_media_type: unsafe extern "system" fn(Out) -> HRESULT,
    create_sample: unsafe extern "system" fn(Out) -> HRESULT,
    create_memory_buffer: unsafe extern "system" fn(u32, Out) -> HRESULT,
    create_device_manager: unsafe extern "system" fn(*mut u32, Out) -> HRESULT,
    create_surface_buffer: unsafe extern "system" fn(*const GUID, *mut c_void, u32, BOOL, Out) -> HRESULT,
    tenum_ex: TEnumEx,
    create_file: CreateFile,
    from_stream: Option<unsafe extern "system" fn(*mut c_void, Out) -> HRESULT>,
    sink_writer_from_url: unsafe extern "system" fn(PCWSTR, *mut c_void, *mut c_void, Out) -> HRESULT,
    source_reader_from_url: unsafe extern "system" fn(PCWSTR, *mut c_void, Out) -> HRESULT,
}

/// Resolves one export, as the type it has in the SDK headers.
unsafe fn symbol<T: Copy>(module: HMODULE, name: PCSTR) -> Option<T> {
    let f = unsafe { GetProcAddress(module, name) }?;
    debug_assert_eq!(size_of::<T>(), size_of::<usize>());
    Some(unsafe { transmute_copy::<unsafe extern "system" fn() -> isize, T>(&f) })
}

/// Calls `create` with an out pointer and takes the COM object it made.
unsafe fn made<T: Interface>(create: impl FnOnce(Out) -> HRESULT) -> windows::core::Result<T> {
    let mut out = std::ptr::null_mut();
    create(&mut out).ok()?;
    Ok(unsafe { T::from_raw(out) })
}

impl Mf {
    /// Loads mfplat.dll and mfreadwrite.dll from System32 and starts Media Foundation; `None` without it.
    pub fn load() -> Option<Mf> {
        unsafe {
            let plat = LoadLibraryExW(w!("mfplat.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
            let rw = LoadLibraryExW(w!("mfreadwrite.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
            let startup: unsafe extern "system" fn(u32, u32) -> HRESULT = symbol(plat, s!("MFStartup"))?;
            let mf = Mf {
                shutdown: symbol(plat, s!("MFShutdown"))?,
                create_attributes: symbol(plat, s!("MFCreateAttributes"))?,
                create_media_type: symbol(plat, s!("MFCreateMediaType"))?,
                create_sample: symbol(plat, s!("MFCreateSample"))?,
                create_memory_buffer: symbol(plat, s!("MFCreateMemoryBuffer"))?,
                create_device_manager: symbol(plat, s!("MFCreateDXGIDeviceManager"))?,
                create_surface_buffer: symbol(plat, s!("MFCreateDXGISurfaceBuffer"))?,
                tenum_ex: symbol(plat, s!("MFTEnumEx"))?,
                from_stream: symbol(plat, s!("MFCreateMFByteStreamOnStream")),
                create_file: symbol(plat, s!("MFCreateFile"))?,
                sink_writer_from_url: symbol(rw, s!("MFCreateSinkWriterFromURL"))?,
                source_reader_from_url: symbol(rw, s!("MFCreateSourceReaderFromURL"))?,
            };
            // The libraries stay loaded for the life of the process.
            startup(MF_VERSION, MFSTARTUP_FULL).ok().ok()?;
            Some(mf)
        }
    }

    pub fn create_attributes(&self, size: u32) -> windows::core::Result<IMFAttributes> {
        unsafe { made(|out| (self.create_attributes)(out, size)) }
    }

    pub fn create_media_type(&self) -> windows::core::Result<IMFMediaType> {
        unsafe { made(|out| (self.create_media_type)(out)) }
    }

    pub fn create_sample(&self) -> windows::core::Result<IMFSample> {
        unsafe { made(|out| (self.create_sample)(out)) }
    }

    pub fn create_memory_buffer(&self, len: u32) -> windows::core::Result<IMFMediaBuffer> {
        unsafe { made(|out| (self.create_memory_buffer)(len, out)) }
    }

    /// A DXGI device manager and its reset token.
    pub fn create_dxgi_device_manager(&self) -> windows::core::Result<(u32, IMFDXGIDeviceManager)> {
        let mut token = 0u32;
        let manager = unsafe { made(|out| (self.create_device_manager)(&mut token, out)) }?;
        Ok((token, manager))
    }

    /// A media buffer over subresource 0 of `texture`, rows top-down.
    pub fn create_dxgi_surface_buffer(&self, texture: &ID3D11Texture2D) -> windows::core::Result<IMFMediaBuffer> {
        unsafe { made(|out| (self.create_surface_buffer)(&ID3D11Texture2D::IID, texture.as_raw(), 0, BOOL(0), out)) }
    }

    /// `MFTEnumEx` for one category, flags and output type.
    pub fn enum_transforms(
        &self,
        category: GUID,
        flags: u32,
        output: &MFT_REGISTER_TYPE_INFO,
    ) -> windows::core::Result<Vec<IMFActivate>> {
        let mut array: *mut *mut c_void = std::ptr::null_mut();
        let mut count = 0u32;
        unsafe {
            (self.tenum_ex)(category, flags, std::ptr::null(), output, &mut array, &mut count).ok()?;
            // Takes over the references the array held.
            let list = (0..count as usize).map(|i| *array.add(i)).filter(|raw| !raw.is_null());
            let list = list.map(|raw| IMFActivate::from_raw(raw)).collect();
            if !array.is_null() {
                CoTaskMemFree(Some(array as *const c_void));
            }
            Ok(list)
        }
    }

    pub fn memory_stream(&self, stream: &windows::Win32::System::Com::IStream) -> windows::core::Result<IMFByteStream> {
        let create = self.from_stream.ok_or_else(windows::core::Error::empty)?;
        unsafe { made(|out| create(stream.as_raw(), out)) }
    }

    pub fn create_file(
        &self,
        access: MF_FILE_ACCESSMODE,
        open: MF_FILE_OPENMODE,
        flags: MF_FILE_FLAGS,
        path: &HSTRING,
    ) -> windows::core::Result<IMFByteStream> {
        unsafe { made(|out| (self.create_file)(access, open, flags, PCWSTR(path.as_ptr()), out)) }
    }

    /// A sink writer onto `stream`; the container comes from `attributes` (`MF_TRANSCODE_CONTAINERTYPE`).
    pub fn create_sink_writer(
        &self,
        stream: &IMFByteStream,
        attributes: &IMFAttributes,
    ) -> windows::core::Result<IMFSinkWriter> {
        unsafe { made(|out| (self.sink_writer_from_url)(PCWSTR::null(), stream.as_raw(), attributes.as_raw(), out)) }
    }

    pub fn create_source_reader(&self, url: &HSTRING) -> windows::core::Result<IMFSourceReader> {
        unsafe { made(|out| (self.source_reader_from_url)(PCWSTR(url.as_ptr()), std::ptr::null_mut(), out)) }
    }

    /// Reads an allocated string attribute, such as an encoder's friendly name.
    pub fn string_attribute(attributes: &IMFAttributes, key: &GUID) -> Option<String> {
        let (mut value, mut len) = (PWSTR::null(), 0u32);
        unsafe {
            attributes.GetAllocatedString(key, &mut value, &mut len).ok()?;
            let text = value.to_string().ok();
            CoTaskMemFree(Some(value.0 as *const c_void));
            text.filter(|t| !t.is_empty())
        }
    }
}

impl Drop for Mf {
    fn drop(&mut self) {
        unsafe {
            let _ = (self.shutdown)();
        }
    }
}

/// The process's Media Foundation, loaded on first use; `None` when the computer has none.
pub fn shared() -> Option<&'static Mf> {
    static MF: OnceLock<Option<Mf>> = OnceLock::new();
    MF.get_or_init(Mf::load).as_ref()
}
