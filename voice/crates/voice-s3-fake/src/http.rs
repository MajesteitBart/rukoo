//! HTTP/1 request framing for local test servers. A byte limit simulates a dropped upload.
use std::io::{self, BufRead};

pub(crate) struct RequestHead {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
}

pub(crate) fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
}

/// Header names come back in lowercase.
pub(crate) fn read_head(reader: &mut impl BufRead) -> io::Result<Option<RequestHead>> {
    let mut line = String::new();
    // Skip blank lines between requests.
    while line.trim().is_empty() {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(None);
        }
    }
    let mut parts = line.trim_end().split(' ');
    let (method, target) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("/").to_string());
    let (mut headers, mut header) = (Vec::new(), String::new());
    let pair = |(name, value): (&str, &str)| (name.trim().to_ascii_lowercase(), value.trim().to_string());
    loop {
        header.clear();
        match reader.read_line(&mut header)? {
            0 => return Err(io::ErrorKind::UnexpectedEof.into()),
            _ if header.trim_end().is_empty() => return Ok(Some(RequestHead { method, target, headers })),
            _ => headers.extend(header.split_once(':').map(pair)),
        }
    }
}

pub(crate) fn read_body(
    reader: &mut impl BufRead,
    headers: &[(String, String)],
    limit: Option<u64>,
) -> io::Result<Vec<u8>> {
    let mut body = Vec::new();
    if header(headers, "transfer-encoding").is_some_and(|v| v.to_ascii_lowercase().contains("chunked")) {
        loop {
            let mut size = String::new();
            reader.read_line(&mut size)?;
            let size = u64::from_str_radix(size.trim().split(';').next().unwrap_or(""), 16)
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "bad chunk size"))?;
            if size == 0 {
                // Trailers, then the blank line.
                let mut trailer = String::new();
                while reader.read_line(&mut trailer)? != 0 && !trailer.trim().is_empty() {
                    trailer.clear();
                }
                return Ok(body);
            }
            let take = limit.map_or(size, |limit| size.min(limit.saturating_sub(body.len() as u64)));
            let start = body.len();
            body.resize(start + take as usize, 0);
            reader.read_exact(&mut body[start..])?;
            if take < size {
                return Ok(body);
            }
            reader.read_exact(&mut [0u8; 2])?;
        }
    }
    let length: u64 = header(headers, "content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    body.resize(limit.map_or(length, |limit| length.min(limit)) as usize, 0);
    reader.read_exact(&mut body)?;
    Ok(body)
}
