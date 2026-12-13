/// Extract the three assigned literals, including a JavaScript value on the next line.
fn pins(source: &'static str, variables: [&str; 3]) -> [&'static str; 3] {
    variables.map(|variable| {
        let mut lines = source.lines().map(str::trim).filter(|line| !line.is_empty());
        let value = lines
            .find_map(|line| line.strip_prefix(variable)?.trim_start().strip_prefix('='))
            .unwrap_or_else(|| panic!("missing assignment to {variable}"))
            .trim();
        let value = if value.is_empty() { lines.next().expect("assigned value") } else { value };
        value.trim_end_matches(';').trim().trim_matches('\'')
    })
}

pub fn installers() -> [[&'static str; 3]; 2] {
    [
        pins(
            include_str!("../../../../scripts/speaker-assets.ps1"),
            ["$NemotronUrl", "$NemotronSize", "$NemotronSha256"],
        ),
        pins(
            include_str!("../../../../scripts/speaker-assets.mjs"),
            ["const NEMOTRON_URL", "const NEMOTRON_SIZE", "const NEMOTRON_SHA256"],
        ),
    ]
}
