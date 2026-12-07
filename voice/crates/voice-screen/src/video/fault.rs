//! The `write-fail=video@<ms>` test switch (spec 4.2): from then on the MP4 byte stream's writes fail with a full
//! disk, so the sink writer reports `0x80070070` from `WriteSample`. A COM object by hand (`#[implement]` needs
//! `windows-core` as a dependency) that passes every call on; only the writes look at the switch. `--test` only.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use windows::core::{IUnknown, IUnknown_Vtbl, Interface, BOOL, GUID, HRESULT};
use windows::Win32::Foundation::{E_NOINTERFACE, E_POINTER};
use windows::Win32::Media::MediaFoundation::{IMFByteStream, IMFByteStream_Vtbl, MFBYTESTREAM_SEEK_ORIGIN};
use windows::Win32::System::Com::IAgileObject;

/// `ERROR_DISK_FULL` as an HRESULT.
const DISK_FULL: HRESULT = HRESULT(0x8007_0070u32 as i32);

/// The object: the vtable pointer first, as COM lays it out.
#[repr(C)]
struct FailingStream {
    vtable: &'static IMFByteStream_Vtbl,
    refs: AtomicU32,
    inner: IMFByteStream,
    failing: Arc<AtomicBool>,
}

/// Wraps `inner`; its writes fail with a full disk once `failing` is set.
pub fn wrap(inner: IMFByteStream, failing: Arc<AtomicBool>) -> IMFByteStream {
    let object = Box::new(FailingStream { vtable: &VTABLE, refs: AtomicU32::new(1), inner, failing });
    // Takes over the one reference the box was made with.
    unsafe { IMFByteStream::from_raw(Box::into_raw(object).cast()) }
}

static VTABLE: IMFByteStream_Vtbl = IMFByteStream_Vtbl {
    base__: IUnknown_Vtbl { QueryInterface: query_interface, AddRef: add_ref, Release: release },
    GetCapabilities: get_capabilities,
    GetLength: get_length,
    SetLength: set_length,
    GetCurrentPosition: get_current_position,
    SetCurrentPosition: set_current_position,
    IsEndOfStream: is_end_of_stream,
    Read: read,
    BeginRead: begin_read,
    EndRead: end_read,
    Write: write,
    BeginWrite: begin_write,
    EndWrite: end_write,
    Seek: seek,
    Flush: flush,
    Close: close,
};

/// # Safety
/// `this` is a `FailingStream` that `wrap` made and that still has a reference.
unsafe fn object<'a>(this: *mut c_void) -> &'a FailingStream {
    unsafe { &*(this as *const FailingStream) }
}

/// # Safety
/// As for `object`.
unsafe fn inner<'a>(this: *mut c_void) -> (*mut c_void, &'a IMFByteStream_Vtbl) {
    let stream = unsafe { object(this) };
    (stream.inner.as_raw(), stream.inner.vtable())
}

unsafe fn failing(this: *mut c_void) -> bool {
    unsafe { object(this) }.failing.load(Ordering::SeqCst)
}

unsafe extern "system" fn query_interface(this: *mut c_void, iid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    if iid.is_null() || out.is_null() {
        return E_POINTER;
    }
    let iid = unsafe { *iid };
    if iid == IUnknown::IID || iid == IMFByteStream::IID || iid == IAgileObject::IID {
        unsafe {
            add_ref(this);
            *out = this;
        }
        HRESULT(0)
    } else {
        unsafe { *out = std::ptr::null_mut() };
        E_NOINTERFACE
    }
}

unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
    unsafe { object(this) }.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn release(this: *mut c_void) -> u32 {
    let left = unsafe { object(this) }.refs.fetch_sub(1, Ordering::AcqRel) - 1;
    if left == 0 {
        // The last reference: the inner stream is released with the box.
        drop(unsafe { Box::from_raw(this as *mut FailingStream) });
    }
    left
}

/// Methods that pass their arguments unchanged to the same method of the inner stream.
macro_rules! pass_on {
    ($($name:ident => $method:ident($($arg:ident: $ty:ty),*);)*) => {$(
        unsafe extern "system" fn $name(this: *mut c_void, $($arg: $ty),*) -> HRESULT {
            let (raw, vtable) = unsafe { inner(this) };
            unsafe { (vtable.$method)(raw, $($arg),*) }
        }
    )*};
}

pass_on! {
    get_capabilities => GetCapabilities(out: *mut u32);
    get_length => GetLength(out: *mut u64);
    get_current_position => GetCurrentPosition(out: *mut u64);
    set_current_position => SetCurrentPosition(position: u64);
    is_end_of_stream => IsEndOfStream(out: *mut BOOL);
    read => Read(pb: *mut u8, cb: u32, out: *mut u32);
    begin_read => BeginRead(pb: *mut u8, cb: u32, callback: *mut c_void, state: *mut c_void);
    end_read => EndRead(result: *mut c_void, out: *mut u32);
    seek => Seek(origin: MFBYTESTREAM_SEEK_ORIGIN, offset: i64, flags: u32, out: *mut u64);
    flush => Flush();
    close => Close();
}

unsafe extern "system" fn set_length(this: *mut c_void, length: u64) -> HRESULT {
    if unsafe { failing(this) } {
        return DISK_FULL;
    }
    let (raw, vtable) = unsafe { inner(this) };
    unsafe { (vtable.SetLength)(raw, length) }
}

unsafe extern "system" fn write(this: *mut c_void, pb: *const u8, cb: u32, out: *mut u32) -> HRESULT {
    if unsafe { failing(this) } {
        return DISK_FULL;
    }
    let (raw, vtable) = unsafe { inner(this) };
    unsafe { (vtable.Write)(raw, pb, cb, out) }
}

/// A failing write writes nothing and completes; `EndWrite` then reports the full disk, as a real file stream does.
unsafe extern "system" fn begin_write(
    this: *mut c_void,
    pb: *const u8,
    cb: u32,
    callback: *mut c_void,
    state: *mut c_void,
) -> HRESULT {
    let cb = if unsafe { failing(this) } { 0 } else { cb };
    let (raw, vtable) = unsafe { inner(this) };
    unsafe { (vtable.BeginWrite)(raw, pb, cb, callback, state) }
}

unsafe extern "system" fn end_write(this: *mut c_void, result: *mut c_void, out: *mut u32) -> HRESULT {
    let (raw, vtable) = unsafe { inner(this) };
    let done = unsafe { (vtable.EndWrite)(raw, result, out) };
    if unsafe { failing(this) } {
        return DISK_FULL;
    }
    done
}
