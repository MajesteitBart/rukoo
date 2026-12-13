//! The general pasteboard behind [`Clipboard`]. AppKit has no lock like Windows' open clipboard, so
//! `changeCount` is the only ordering and the restore looks at it as late as it can.

use crate::clipboard::{self, Clipboard};
use crate::InputError;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSPasteboard, NSPasteboardAccessBehavior, NSPasteboardContentsOptions, NSPasteboardItem, NSPasteboardType,
    NSPasteboardTypeString, NSPasteboardWriting,
};
use objc2_foundation::{NSArray, NSData, NSString};
use std::sync::{Mutex, PoisonError};

/// `NSPasteboardTypeString` is an extern static; linking the framework is what makes reading it safe.
fn string_type() -> &'static NSPasteboardType {
    unsafe { NSPasteboardTypeString }
}

/// From macOS 15.4 a programmatic read of another app's copy asks the user unless "Always allow".
fn reads_allowed() -> bool {
    !objc2::available!(macos = 15.4)
        || autoreleasepool(|_| NSPasteboard::generalPasteboard().accessBehavior())
            == NSPasteboardAccessBehavior::AlwaysAllow
}

pub(crate) struct Pasteboard;

impl Clipboard for Pasteboard {
    type Snapshot = Vec<Vec<(String, Vec<u8>)>>;
    fn sequence(&self) -> u32 {
        autoreleasepool(|_| count(&NSPasteboard::generalPasteboard()))
    }
    fn may_read(&self) -> bool {
        reads_allowed()
    }
    fn snapshot(&mut self) -> Result<Self::Snapshot, InputError> {
        autoreleasepool(|_| {
            let Some(contents) = NSPasteboard::generalPasteboard().pasteboardItems() else {
                return Ok(Vec::new());
            };
            let items = contents.to_vec().into_iter().map(|item| {
                // A type its owner can't render yet is left out rather than failing the whole paste.
                let types = item.types().to_vec().into_iter();
                types.filter_map(|name| item.dataForType(&name).map(|data| (name.to_string(), data.to_vec()))).collect()
            });
            Ok(items.collect())
        })
    }
    /// Off Universal Clipboard; the count `prepareForNewContentsWithOptions` gives stays this text's.
    fn set_text(&mut self, text: &str) -> Result<u32, InputError> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            let ours = board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly) as u32;
            if !board.setString_forType(&NSString::from_str(text), string_type()) {
                return Err(InputError::Clipboard("The pasteboard refused the text.".into()));
            }
            // The empty types clipboard managers honour as "don't keep this".
            for hidden in ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType"] {
                if !board.setData_forType(Some(&NSData::with_bytes(&[])), &NSString::from_str(hidden)) {
                    return Err(InputError::Clipboard(format!("The pasteboard refused {hidden}.")));
                }
            }
            Ok(ours)
        })
    }
    fn text(&mut self) -> Result<(Option<String>, u32), InputError> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            let text = board.stringForType(string_type()).map(|text| text.to_string());
            Ok((text, count(&board)))
        })
    }
    fn restore(&mut self, snapshot: &Self::Snapshot, expected: Option<u32>) -> Result<bool, InputError> {
        autoreleasepool(|_| {
            let board = NSPasteboard::generalPasteboard();
            // Built before the last look; refused types and empty items are left out, as on Windows.
            let items: Vec<Retained<NSPasteboardItem>> = snapshot
                .iter()
                .filter_map(|types| {
                    let item = NSPasteboardItem::new();
                    let mut kept = false;
                    for (name, data) in types {
                        kept |= item.setData_forType(&NSData::with_bytes(data), &NSString::from_str(name));
                    }
                    kept.then_some(item)
                })
                .collect();
            if items.is_empty() && !snapshot.is_empty() {
                return Err(InputError::Clipboard("The pasteboard refused the copied items.".into()));
            }
            // A copy landing between this last look and `clearContents` is the one case Voice can't see.
            let current = count(&board);
            if expected.is_some_and(|ours| current != ours) {
                return Ok(false);
            }
            board.clearContents();
            if items.is_empty() {
                return Ok(true);
            }
            let objects: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> =
                items.into_iter().map(ProtocolObject::from_retained).collect();
            if !board.writeObjects(&NSArray::from_retained_slice(&objects)) {
                return Err(InputError::Clipboard("The pasteboard refused the copied items.".into()));
            }
            Ok(true)
        })
    }
}

/// `NSPasteboard.changeCount` cut to the trait's width; it is only compared for equality.
fn count(board: &NSPasteboard) -> u32 {
    board.changeCount() as u32
}

/// The hash of [`copy_hidden`]'s last text and its change count: unchanged, the pasteboard holds it.
static HIDDEN: Mutex<Option<(u64, u32)>> = Mutex::new(None);

fn fingerprint(text: &str) -> u64 {
    use std::{collections::hash_map::DefaultHasher, hash::BuildHasher, hash::BuildHasherDefault};
    BuildHasherDefault::<DefaultHasher>::default().hash_one(text)
}

pub fn copy_hidden(text: &str) -> Result<(), InputError> {
    // After a pending paste restore, which would otherwise put the user's old clipboard back over it.
    let _turn = clipboard::enter();
    let written = Pasteboard.set_text(text)?;
    *HIDDEN.lock().unwrap_or_else(PoisonError::into_inner) = Some((fingerprint(text), written));
    Ok(())
}

pub fn clear_if(text: &str) -> Result<bool, InputError> {
    let _turn = clipboard::enter();
    let written = HIDDEN
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .filter(|(hash, _)| *hash == fingerprint(text))
        .map(|(_, written)| written);
    autoreleasepool(|_| {
        let board = NSPasteboard::generalPasteboard();
        let before = count(&board);
        let holds = match written {
            Some(written) => before == written,
            // A read would make macOS ask about a code Voice copied minutes ago: it stays.
            None if !reads_allowed() => false,
            None => board.stringForType(string_type()).is_some_and(|current| current.to_string() == text),
        };
        // A copy that lands during this check wins, as on Windows, where the clipboard stays open.
        if !holds || count(&board) != before {
            return Ok(false);
        }
        board.clearContents();
        Ok(true)
    })
}
