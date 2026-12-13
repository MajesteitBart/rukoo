//! A lenient URL splitter with Python's `urlparse` behavior. Endpoints are typed by users and may hold
//! placeholders such as `{model}`, so they are split as text, never parsed and re-encoded strictly.

pub(crate) struct Parts<'a> {
    pub scheme: &'a str,
    pub netloc: &'a str,
    pub path: &'a str,
}

pub(crate) fn split(url: &str) -> Parts<'_> {
    let mut rest = url;
    let mut scheme = "";
    if let Some(colon) = rest.find(':') {
        let candidate = &rest[..colon];
        if candidate.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
            && candidate.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        {
            scheme = candidate;
            rest = &rest[colon + 1..];
        }
    }
    let mut netloc = "";
    if let Some(after) = rest.strip_prefix("//") {
        let end = after.find(['/', '?', '#']).unwrap_or(after.len());
        (netloc, rest) = after.split_at(end);
    }
    let mut path = &rest[..rest.find(['?', '#']).unwrap_or(rest.len())];
    // urlparse moves ";params" of the last segment out of the path.
    let last_segment = path.rfind('/').map_or(0, |slash| slash + 1);
    if let Some(semicolon) = path[last_segment..].find(';') {
        path = &path[..last_segment + semicolon];
    }
    Parts { scheme, netloc, path }
}

impl Parts<'_> {
    fn host_port(&self) -> &str {
        self.netloc.rsplit('@').next().unwrap_or("")
    }

    /// The lowercased host without user info, port or IPv6 brackets.
    pub fn hostname(&self) -> String {
        let host_port = self.host_port();
        let host = match host_port.strip_prefix('[') {
            Some(bracketed) => bracketed.split(']').next(),
            None => host_port.split(':').next(),
        };
        host.unwrap_or("").to_lowercase()
    }

    pub fn port(&self) -> Option<&str> {
        let host_port = self.host_port();
        let after_host = match host_port.strip_prefix('[') {
            Some(bracketed) => bracketed.split_once(']').map_or("", |(_, rest)| rest),
            None => host_port.find(':').map_or("", |colon| &host_port[colon..]),
        };
        after_host.strip_prefix(':').filter(|port| !port.is_empty())
    }

    /// Scheme and host with a new path; query, params and fragment are dropped.
    pub fn with_path(&self, path: &str) -> String {
        let scheme = if self.scheme.is_empty() { String::new() } else { format!("{}:", self.scheme.to_lowercase()) };
        let netloc = if self.netloc.is_empty() { String::new() } else { format!("//{}", self.netloc) };
        format!("{scheme}{netloc}{path}")
    }
}

pub fn endpoint_host(endpoint: &str) -> String {
    split(endpoint.trim()).hostname()
}

/// Hosts on this computer. Audio sent there never leaves it, so it needs no cloud consent.
pub fn is_local_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "0.0.0.0")
}

/// `_replace_endpoint_path`: replaces the first suffix the path ends with, or appends.
pub(crate) fn replace_path_suffix(endpoint: &str, suffixes: &[&str], replacement: &str) -> String {
    let parts = split(endpoint);
    let path = parts.path.trim_end_matches('/');
    let base = suffixes.iter().find_map(|suffix| path.strip_suffix(suffix)).unwrap_or(path);
    parts.with_path(&format!("{base}{replacement}"))
}

/// Python's `urllib.parse.quote(text, safe=...)`: letters, digits, `_.-~` and `safe` stay,
/// everything else is percent-encoded as UTF-8.
pub(crate) fn quote(text: &str, safe: &str) -> String {
    let keep = |c: char| c.is_ascii_alphanumeric() || "_.-~".contains(c) || (c.is_ascii() && safe.contains(c));
    let encode = |byte: u8| if keep(byte as char) { (byte as char).to_string() } else { format!("%{byte:02X}") };
    text.bytes().map(encode).collect()
}

/// Host and, when the URL names one, port, for messages.
pub(crate) fn host_and_port(url: &str) -> String {
    let parts = split(url.trim());
    let host = parts.hostname();
    match parts.port() {
        Some(port) if host.contains(':') => format!("[{host}]:{port}"),
        Some(port) => format!("{host}:{port}"),
        None => host,
    }
}
