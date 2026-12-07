//! The fake S3 over real HTTP: each fault does what its comment says, plus routing, auth,
//! ranges, multipart and the on-disk folder.

use std::time::Duration;

use voice_s3_fake::{FakeS3, Op};

const CREDENTIAL: &str = "X-Amz-Credential=test-key%2F20261102%2Fus-east-1%2Fs3%2Faws4_request";

#[rustfmt::skip]
#[path = "../../../test-support/tempdir.rs"]
mod tempdir;
use tempdir::TempDir as Scratch;

fn start() -> FakeS3 {
    FakeS3::start("test", "test-key", None).unwrap()
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(10)))
        .build()
        .into()
}

/// A path-style URL for `key` with an access key and `query`.
fn url(fake: &FakeS3, key: &str, query: &str) -> String {
    let sep = if query.is_empty() { "" } else { "&" };
    format!("{}/test/{key}?{CREDENTIAL}{sep}{query}", fake.endpoint())
}

struct Got {
    status: u16,
    body: Vec<u8>,
    etag: Option<String>,
    range: Option<String>,
}

fn got(result: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Got, ureq::Error> {
    let mut response = result?;
    let header = |name: &str| response.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let etag = header("etag");
    let range = header("content-range");
    let status = response.status().as_u16();
    let body = response.body_mut().read_to_vec()?;
    Ok(Got { status, body, etag, range })
}

fn put(fake: &FakeS3, key: &str, body: &[u8]) -> Result<Got, ureq::Error> {
    got(agent().put(url(fake, key, "")).send(body))
}

fn get(fake: &FakeS3, key: &str) -> Got {
    got(agent().get(url(fake, key, "")).call()).unwrap()
}

fn text(got: &Got) -> String {
    String::from_utf8_lossy(&got.body).into_owned()
}

fn create(fake: &FakeS3, key: &str) -> String {
    let reply = got(agent().post(url(fake, key, "uploads")).send_empty()).unwrap();
    assert_eq!(reply.status, 200);
    let body = text(&reply);
    let start = body.find("<UploadId>").unwrap() + "<UploadId>".len();
    let end = body.find("</UploadId>").unwrap();
    body[start..end].to_string()
}

fn upload_part(fake: &FakeS3, key: &str, id: &str, number: u16, body: &[u8]) -> Got {
    got(agent().put(url(fake, key, &format!("partNumber={number}&uploadId={id}"))).send(body)).unwrap()
}

fn complete(fake: &FakeS3, key: &str, id: &str, etags: &[String]) -> Got {
    let mut body = String::from("<CompleteMultipartUpload>");
    for (i, etag) in etags.iter().enumerate() {
        body.push_str(&format!(
            "<Part><ETag>{}</ETag><PartNumber>{}</PartNumber></Part>",
            etag.replace('"', "&quot;"),
            i + 1
        ));
    }
    body.push_str("</CompleteMultipartUpload>");
    got(agent().post(url(fake, key, &format!("uploadId={id}"))).send(body.as_bytes())).unwrap()
}

#[test]
fn requests_need_the_access_key_and_an_unexpired_url() {
    let fake = start();
    put(&fake, "k", b"x").unwrap();
    let call = |url: String| got(agent().get(url).call()).unwrap();
    let base = format!("{}/test/k", fake.endpoint());

    for (query, status, code) in [
        (String::new(), 403, "AccessDenied"),
        ("?X-Amz-Credential=other%2F20261102%2Fus-east-1%2Fs3%2Faws4_request".into(), 403, "InvalidAccessKeyId"),
        (
            format!("?{CREDENTIAL}&X-Amz-Date=20200101T000000Z&X-Amz-Expires=900&X-Amz-Signature=00"),
            403,
            "Request has expired",
        ),
    ] {
        let reply = call(format!("{base}{query}"));
        assert_eq!(reply.status, status);
        assert!(text(&reply).contains(code));
    }
    assert_eq!(
        call(format!("{base}?{CREDENTIAL}&X-Amz-Date=20990101T000000Z&X-Amz-Expires=900&X-Amz-Signature=00")).status,
        200
    );

    // The header form of the credential works too.
    let header = got(agent()
        .get(&base)
        .header(
            "Authorization",
            "AWS4-HMAC-SHA256 Credential=test-key/20261102/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=00",
        )
        .call())
    .unwrap();
    assert_eq!(header.status, 200);

    let other_bucket = call(format!("{}/other/k?{CREDENTIAL}", fake.endpoint()));
    assert_eq!(other_bucket.status, 404);
    assert!(text(&other_bucket).contains("<Code>NoSuchBucket</Code>"));
}

#[test]
fn r2_parts_refuses_unequal_non_last_parts() {
    let fake = start();
    let upload = |sizes: &[usize]| {
        let id = create(&fake, "obj");
        let etags: Vec<String> = sizes
            .iter()
            .enumerate()
            .map(|(i, &size)| {
                let reply = upload_part(&fake, "obj", &id, i as u16 + 1, &vec![i as u8; size]);
                assert_eq!(reply.status, 200);
                reply.etag.unwrap()
            })
            .collect();
        complete(&fake, "obj", &id, &etags)
    };
    assert_eq!(upload(&[5, 4, 3]).status, 200);
    fake.faults().r2_parts = true;
    let refused = upload(&[5, 4, 3]);
    assert_eq!(refused.status, 400);
    assert!(text(&refused).contains("<Code>InvalidPart</Code>"));
    assert_eq!(upload(&[5, 5, 6]).status, 400);
    assert_eq!(upload(&[5, 5, 3]).status, 200);
    assert_eq!(upload(&[5]).status, 200);
    assert_eq!(fake.objects()[0].1, vec![0u8; 5]);
}

#[test]
fn abort_discards_the_incomplete_upload() {
    let fake = start();
    let id = create(&fake, "obj");
    upload_part(&fake, "obj", &id, 1, b"part");
    let abort = || got(agent().delete(url(&fake, "obj", &format!("uploadId={id}"))).call()).unwrap().status;
    assert_eq!(abort(), 204);
    assert_eq!(abort(), 404);
    assert!(fake.objects().is_empty());
}

#[test]
fn a_folder_keeps_objects_across_a_restart_on_the_same_port() {
    let dir = Scratch::new("restart");
    let fake = FakeS3::start("test", "test-key", Some(dir.path().to_path_buf())).unwrap();
    let endpoint = fake.endpoint();
    let port: u16 = endpoint.rsplit(':').next().unwrap().parse().unwrap();
    put(&fake, "rkv1/a/b", b"RKV1 one").unwrap();
    put(&fake, "rkv1/c", b"RKV1 two").unwrap();
    let id = create(&fake, "rkv1/big");
    upload_part(&fake, "rkv1/big", &id, 1, b"part one");
    // A key with characters no file name may hold is refused, not stored elsewhere.
    assert_eq!(put(&fake, "bad%3Aname", b"x").unwrap().status, 400);
    fake.stop();

    // objects/ holds only object bytes, in folders by key.
    let objects = dir.path().join("objects");
    assert_eq!(std::fs::read(objects.join("rkv1").join("a").join("b")).unwrap(), b"RKV1 one");
    assert_eq!(std::fs::read(objects.join("rkv1").join("c")).unwrap(), b"RKV1 two");
    assert_eq!(std::fs::read_to_string(dir.path().join("uploads").join(&id).join("key")).unwrap(), "rkv1/big");

    let fake = FakeS3::start_on(port, "test", "test-key", Some(dir.path().to_path_buf())).unwrap();
    assert_eq!(fake.endpoint(), endpoint);
    let keys: Vec<String> = fake.objects().into_iter().map(|(k, _)| k).collect();
    assert_eq!(keys, ["rkv1/a/b", "rkv1/c"]);
    assert_eq!(get(&fake, "rkv1/a/b").body, b"RKV1 one");
    let etag = upload_part(&fake, "rkv1/big", &id, 2, b"two").etag.unwrap();
    let listed = text(&got(agent().get(url(&fake, "rkv1/big", &format!("uploadId={id}"))).call()).unwrap());
    let first = listed.split("<ETag>").nth(1).and_then(|s| s.split("</ETag>").next()).unwrap().replace("&quot;", "\"");
    assert_eq!(complete(&fake, "rkv1/big", &id, &[first, etag]).status, 200);
    assert_eq!(get(&fake, "rkv1/big").body, b"part onetwo");
    let partial = got(agent().get(url(&fake, "rkv1/big", "")).header("Range", "bytes=5-7").call()).unwrap();
    assert_eq!(partial.range.as_deref(), Some("bytes 5-7/11"));
    assert_eq!(partial.body, b"one");
    assert!(!dir.path().join("uploads").join(&id).exists());

    got(agent().delete(url(&fake, "rkv1/a/b", "")).call()).unwrap();
    assert!(!objects.join("rkv1").join("a").exists(), "empty folders go");
    fake.stop();

    // One JSON line per answered request, across both runs.
    let log = std::fs::read_to_string(dir.path().join("log.jsonl")).unwrap();
    let lines: Vec<&str> = log.lines().collect();
    assert_eq!(lines.len(), 12, "{log}");
    assert!(
        lines[0].starts_with("{\"op\":\"put\",\"key\":\"rkv1/a/b\",\"part\":null,\"bytes\":8,\"status\":200,\"at\":")
    );
    assert!(lines[3].starts_with("{\"op\":\"upload_part\",\"key\":\"rkv1/big\",\"part\":1,"));
    assert!(log.contains("\"op\":\"list_parts\""));
    assert!(log.contains("\"op\":\"complete\""));
    assert!(lines.iter().all(|l| l.starts_with('{') && l.ends_with('}')));
}

#[test]
fn listings_page_and_group() {
    let fake = start();
    for key in ["p/a/1", "p/a/2", "p/b/1", "p/c", "q/1"] {
        put(&fake, key, b"x").unwrap();
    }
    let list = |query: &str| {
        text(&got(agent().get(format!("{}/test?list-type=2&{CREDENTIAL}&{query}", fake.endpoint())).call()).unwrap())
    };
    let grouped = list("prefix=p%2F&delimiter=%2F");
    assert!(grouped.contains("<CommonPrefixes><Prefix>p/a/</Prefix></CommonPrefixes>"));
    assert!(grouped.contains("<CommonPrefixes><Prefix>p/b/</Prefix></CommonPrefixes>"));
    assert!(grouped.contains("<Key>p/c</Key>"));
    assert!(!grouped.contains("q/1"));
    assert!(grouped.contains("<KeyCount>3</KeyCount>"));

    let page = list("prefix=p%2F&max-keys=2");
    assert!(page.contains("<IsTruncated>true</IsTruncated>"));
    let token = page
        .split("<NextContinuationToken>")
        .nth(1)
        .unwrap()
        .split("</NextContinuationToken>")
        .next()
        .unwrap()
        .to_string();
    let next = list(&format!("prefix=p%2F&max-keys=2&continuation-token={token}"));
    assert!(next.contains("<Key>p/b/1</Key>") && next.contains("<Key>p/c</Key>"));
    assert!(next.contains("<IsTruncated>false</IsTruncated>"));
    assert!(!next.contains("<NextContinuationToken>"));
    let ops: Vec<Op> = fake.log().iter().map(|l| l.op).collect();
    assert_eq!(ops.iter().filter(|&&op| op == Op::List).count(), 3);
}

#[test]
fn delete_many_removes_every_listed_key() {
    let fake = start();
    for key in ["a", "b", "c"] {
        put(&fake, key, b"x").unwrap();
    }
    let body = "<Delete><Object><Key>a</Key></Object><Object><Key>c</Key></Object><Object><Key>missing</Key></Object></Delete>";
    let reply =
        got(agent().post(format!("{}/test?delete&{CREDENTIAL}", fake.endpoint())).send(body.as_bytes())).unwrap();
    assert_eq!(reply.status, 200);
    assert!(text(&reply).contains("<Deleted><Key>a</Key></Deleted>"));
    let keys: Vec<String> = fake.objects().into_iter().map(|(k, _)| k).collect();
    assert_eq!(keys, ["b"]);
    assert_eq!(fake.log().last().unwrap().op, Op::DeleteMany);
}
