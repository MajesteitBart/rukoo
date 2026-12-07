//! The bucket connection from `config.json`'s `storage_sync` object (spec 2.3). The secret is never part of it: it
//! lives in `bucket-secret.bin`.

use sha2::{Digest, Sha256};

use crate::{SyncError, SyncErrorKind};

/// Generates `as_str` and `parse` for an enum of fixed names.
macro_rules! named {
    ($ty:ident { $($variant:ident => $name:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum $ty {
            $($variant,)+
        }

        impl $ty {
            pub fn as_str(self) -> &'static str {
                match self {
                    $($ty::$variant => $name,)+
                }
            }

            pub fn parse(name: &str) -> Option<$ty> {
                match name {
                    $($name => Some($ty::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

named!(Service { Upcloud => "upcloud", R2 => "r2", Other => "other" });
named!(UrlStyle { Path => "path", VirtualHost => "virtual" });
// How long the bucket keeps a meeting's media. Text stays in every case.
named!(BucketRetention { Keep => "keep", Days365 => "days365", Days90 => "days90" });

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SyncConfig {
    pub service: Service,
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub prefix: String,
    pub access_key_id: String,
    pub url_style: UrlStyle,
    pub retention: BucketRetention,
}

impl SyncConfig {
    /// From config.json's `storage_sync` object, text trimmed. A missing `service` is `upcloud` as on the Settings
    /// page, an unknown one `other`; a missing or unknown `urlStyle` is `path` and `retention` is `keep`; an empty
    /// region is `auto` for R2 and `us-east-1` otherwise. Refused: a bad endpoint (`Endpoint`), an empty or malformed
    /// bucket name (`Bucket`) and an empty access key id (`Auth`). Other keys, such as `enabled`, are the engine's.
    pub fn from_json(value: &serde_json::Value) -> Result<SyncConfig, SyncError> {
        let text =
            |name: &str| value.get(name).and_then(serde_json::Value::as_str).map(str::trim).unwrap_or("").to_string();
        let service = match value.get("service").and_then(serde_json::Value::as_str) {
            None => Service::Upcloud,
            Some(name) => Service::parse(name.trim()).unwrap_or(Service::Other),
        };
        let endpoint = text("endpoint");
        SyncConfig::check_endpoint(&endpoint)?;
        let bucket = text("bucket");
        if bucket.is_empty() {
            return Err(SyncError::new(SyncErrorKind::Bucket, "Fill in the bucket's name."));
        }
        if bucket.chars().any(|c| c == '/' || c == '\\' || c.is_whitespace() || c.is_control()) {
            return Err(SyncError::new(SyncErrorKind::Bucket, "A bucket name has no slashes or spaces."));
        }
        let access_key_id = text("accessKeyId");
        if access_key_id.is_empty() {
            return Err(SyncError::new(SyncErrorKind::Auth, "Fill in the access key ID."));
        }
        let region = match text("region") {
            region if !region.is_empty() => region,
            _ if service == Service::R2 => "auto".to_string(),
            _ => "us-east-1".to_string(),
        };
        Ok(SyncConfig {
            service,
            endpoint,
            region,
            bucket,
            prefix: text("prefix"),
            access_key_id,
            url_style: UrlStyle::parse(&text("urlStyle")).unwrap_or(UrlStyle::Path),
            retention: BucketRetention::parse(&text("retention")).unwrap_or(BucketRetention::Keep),
        })
    }

    /// https, or http to a loopback host; a host and nothing after it but an optional `/`. Plain http elsewhere is
    /// refused (D17): anyone on the path could replay a signed URL within its 15 minutes.
    pub fn check_endpoint(endpoint: &str) -> Result<url::Url, SyncError> {
        let refuse = |message: &str| SyncError::new(SyncErrorKind::Endpoint, message);
        let not_web = "The endpoint isn't a web address. It starts with https://.";
        let text = endpoint.trim();
        if text.is_empty() {
            return Err(refuse("Fill in the endpoint URL."));
        }
        let url = url::Url::parse(text).map_err(|_| refuse(not_web))?;
        let host = url.host().ok_or_else(|| refuse("The endpoint has no host name."))?;
        let loopback = match host {
            url::Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
            url::Host::Ipv4(ip) => ip.is_loopback(),
            url::Host::Ipv6(ip) => ip.is_loopback(),
        };
        match url.scheme() {
            "https" => {}
            "http" if loopback => {}
            "http" => return Err(refuse("The endpoint must start with https://.")),
            _ => return Err(refuse(not_web)),
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err(refuse("The endpoint can't hold a user name or password."));
        }
        if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
            return Err(refuse(
                "The endpoint is the service's address without a path. The bucket and the folder have their own fields.",
            ));
        }
        Ok(url)
    }

    pub fn key_prefix(&self) -> String {
        let folder = self.prefix.trim().trim_matches('/');
        if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        }
    }

    /// Where the objects go: hex SHA-256 of the endpoint's origin, the bucket and the folder. Another place means
    /// everything goes up again; the region, the access key, the URL style and the service only change how Voice
    /// reaches the same objects.
    pub fn target(&self) -> String {
        let origin = SyncConfig::check_endpoint(&self.endpoint)
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_else(|_| self.endpoint.trim().to_ascii_lowercase());
        hash_fields(&[&origin, &self.bucket, &self.key_prefix()])
    }

    /// Hex SHA-256 of service, endpoint, region, bucket, prefix, access key id and URL style (2.3).
    pub fn fingerprint(&self) -> String {
        hash_fields(&[
            self.service.as_str(),
            &self.endpoint,
            &self.region,
            &self.bucket,
            &self.prefix,
            &self.access_key_id,
            self.url_style.as_str(),
        ])
    }
}

fn hash_fields(fields: &[&str]) -> String {
    let mut hash = Sha256::new();
    for (i, field) in fields.iter().enumerate() {
        if i > 0 {
            hash.update([0u8]);
        }
        hash.update(field.as_bytes());
    }
    crate::names::hex(&hash.finalize())
}
