//! Reads an ONNX model's metadata without loading the model: the protobuf `ModelProto`'s top-level
//! `metadata_props` entries, usually after the graph, so this walks the top-level fields and seeks past the rest.

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

const METADATA_PROPS: u64 = 14; // `ModelProto.metadata_props`.
const MAX_ENTRY: u64 = 1024 * 1024; // Real metadata entries are a few bytes; a bigger one has a damaged length.

/// The model's `metadata_props` as key-value pairs; `None` when it can't be read or isn't a well-formed `ModelProto`.
pub fn metadata(path: &Path) -> Option<Vec<(String, String)>> {
    let file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut reader = BufReader::new(file);
    let (mut position, mut entries) = (0, Vec::new());
    while position < len {
        let tag = read_varint(&mut reader, &mut position).filter(|tag| tag >> 3 != 0)?;
        let skip = match tag & 7 {
            0 => read_varint(&mut reader, &mut position).map(|_| 0)?,
            1 => 8,
            5 => 4,
            2 if tag >> 3 != METADATA_PROPS => read_varint(&mut reader, &mut position)?,
            2 => {
                let size =
                    read_varint(&mut reader, &mut position).filter(|&size| size <= MAX_ENTRY.min(len - position))?;
                let mut body = vec![0; size as usize];
                reader.read_exact(&mut body).ok()?;
                position += size;
                entries.push(entry(&body)?);
                0
            }
            _ => return None,
        };
        position = position.checked_add(skip).filter(|&next| next <= len)?;
        reader.seek_relative(skip as i64).ok()?;
    }
    Some(entries)
}

/// A `StringStringEntryProto`: key in field 1, value in field 2.
fn entry(mut body: &[u8]) -> Option<(String, String)> {
    let (mut key, mut value) = (String::new(), String::new());
    while !body.is_empty() {
        let tag = read_varint(&mut body, &mut 0)?;
        let size = match tag & 7 {
            0 => read_varint(&mut body, &mut 0).map(|_| 0)?,
            2 => usize::try_from(read_varint(&mut body, &mut 0)?).ok().filter(|&size| size <= body.len())?,
            _ => return None,
        };
        let (bytes, rest) = body.split_at(size);
        body = rest;
        match (tag & 7, tag >> 3) {
            (2, 1) => key = String::from_utf8(bytes.to_vec()).ok()?,
            (2, 2) => value = String::from_utf8(bytes.to_vec()).ok()?,
            _ => {}
        }
    }
    Some((key, value))
}

/// A base-128 varint, adding its length to `used`; `None` at the end of the input, on a read error or after 10 bytes.
fn read_varint(input: &mut impl Read, used: &mut u64) -> Option<u64> {
    let mut value = 0;
    for count in 0..10 {
        let mut byte = [0];
        input.read_exact(&mut byte).ok()?;
        value |= u64::from(byte[0] & 0x7f) << (7 * count);
        if byte[0] < 0x80 {
            *used += count + 1;
            return Some(value);
        }
    }
    None
}
