//! Dictionary corrections and filler-word removal without a language model (Ownkey's `text_cleanup.py`).
//! Ownkey used Python regexes with lookarounds; Rust's `regex` has none, so the matchers below walk the
//! text by hand with the same leftmost-first, backtracking order Python uses.

use std::collections::HashSet;
use std::ops::Range;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Clear hesitations per language: (code, label, words). Words that carry meaning ("like",
/// "well", "dus", "gewoon") are deliberately absent.
pub const FILLER_LANGUAGES: [(&str, &str, &[&str]); 5] = [
    ("en", "English", &["uh", "uhh", "um", "umm", "uhm", "erm", "er", "mhm"]),
    ("nl", "Dutch", &["uh", "uhm", "eh", "ehm", "euh", "euhm", "hm"]),
    ("de", "German", &["\u{e4}h", "\u{e4}hm", "ehm", "hm", "mh"]),
    ("fr", "French", &["euh", "heu", "hum"]),
    ("es", "Spanish", &["eh", "em", "ehm", "este"]),
];
/// Fillers in one language that are ordinary words in another. When a language here is enabled,
/// its words are never removed, whichever language lists them as a filler.
pub const PROTECTED_WORDS: [(&str, &[&str]); 5] =
    [("en", &[]), ("nl", &["er", "este"]), ("de", &["um", "er", "este"]), ("fr", &["este"]), ("es", &["er"])];
pub const DEFAULT_FILLER_LANGUAGES: [&str; 2] = ["en", "nl"];
const SENTENCE_END: [char; 4] = ['.', '!', '?', '\u{2026}'];
const POST_PUNCTUATION: [char; 7] = [',', ';', ':', '.', '!', '?', '\u{2026}'];
const MARK: char = '\u{0}';

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Correction {
    pub from: String,
    pub to: String,
}

impl Correction {
    pub fn new(from: impl Into<String>, to: impl Into<String>) -> Correction {
        Correction { from: from.into(), to: to.into() }
    }
}

/// The settings cleanup reads, taken from the config snapshot of one recording.
#[derive(Clone, Debug, PartialEq)]
pub struct CleanupConfig {
    pub remove_fillers: bool,
    pub filler_languages: Vec<String>,
    pub custom_fillers: String,
    pub corrections: Vec<Correction>,
}

impl Default for CleanupConfig {
    fn default() -> Self {
        CleanupConfig {
            remove_fillers: true,
            filler_languages: DEFAULT_FILLER_LANGUAGES.iter().map(|code| code.to_string()).collect(),
            custom_fillers: String::new(),
            corrections: Vec::new(),
        }
    }
}

/// Fillers first, then corrections. Only dictation is cleaned: spoken rewrite instructions and
/// meeting transcripts are not.
pub fn clean(text: &str, cfg: &CleanupConfig) -> String {
    if text.is_empty() {
        return String::new();
    }
    let mut text = text.to_string();
    if cfg.remove_fillers {
        text = remove_fillers(&text, &filler_words(&cfg.filler_languages, &cfg.custom_fillers));
    }
    apply_corrections(&text, &cfg.corrections)
}

/// Collapses every whitespace run to one space and trims, like Python's `" ".join(s.split())`.
pub fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Python's `str()` for the JSON scalars Ownkey's config can hold.
fn value_text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(true) => Some("True".into()),
        Value::Bool(false) => Some("False".into()),
        // Differs from Ownkey on purpose: Python turned a null item into the word "None".
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

/// Unique, non-empty terms in their original order; the first spelling wins case-insensitively.
/// A string is split on commas and newlines; a list is used as is; anything else is empty.
pub fn normalize_vocabulary(value: &Value) -> Vec<String> {
    match value {
        Value::String(s) => normalize_vocabulary_str(s),
        Value::Array(items) => dedupe_terms(items.iter().filter_map(value_text)),
        _ => Vec::new(),
    }
}

pub fn normalize_vocabulary_str(text: &str) -> Vec<String> {
    dedupe_terms(text.replace('\n', ",").split(',').map(str::to_string))
}

pub fn normalize_vocabulary_list(items: &[String]) -> Vec<String> {
    dedupe_terms(items.iter().cloned())
}

fn dedupe_terms(items: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let terms = items.map(|item| collapse_whitespace(&item));
    terms.filter(|term| !term.is_empty() && seen.insert(term.to_lowercase())).collect()
}

/// Correction rules with both sides filled, different, and one rule per source (first wins,
/// case-insensitively). Items are `{"from", "to"}` objects or two-item lists.
pub fn normalize_corrections(value: &Value) -> Vec<Correction> {
    let Value::Array(items) = value else {
        return Vec::new();
    };
    let text = |value: Option<&Value>| value.and_then(value_text).unwrap_or_default();
    dedupe_corrections(items.iter().filter_map(|item| match item {
        Value::Object(map) => Some(Correction::new(text(map.get("from")), text(map.get("to")))),
        Value::Array(pair) if pair.len() == 2 => Some(Correction::new(text(pair.first()), text(pair.get(1)))),
        _ => None,
    }))
}

fn dedupe_corrections(rules: impl Iterator<Item = Correction>) -> Vec<Correction> {
    let mut seen = HashSet::new();
    let rules =
        rules.map(|rule| Correction { from: collapse_whitespace(&rule.from), to: collapse_whitespace(&rule.to) });
    let filled = rules.filter(|rule| !rule.from.is_empty() && !rule.to.is_empty() && rule.from != rule.to);
    filled.filter(|rule| seen.insert(rule.from.to_lowercase())).collect()
}

/// Known language codes in order. Defaults only when the setting is absent or malformed: an
/// explicit empty list stays empty, so a user can remove only their own extra words.
pub fn normalize_filler_languages(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => normalize_language_list(items.iter().filter_map(value_text)),
        _ => DEFAULT_FILLER_LANGUAGES.iter().map(|code| code.to_string()).collect(),
    }
}

fn normalize_language_list(codes: impl Iterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let known = |code: &String| FILLER_LANGUAGES.iter().any(|(known, _, _)| known == code);
    codes.map(|code| code.to_lowercase()).filter(|code| known(code) && seen.insert(code.clone())).collect()
}

/// Fillers to remove for the enabled languages, minus words another enabled language needs,
/// then the user's own words, which bypass that protection.
pub fn filler_words<S: AsRef<str>>(languages: &[S], custom: &str) -> Vec<String> {
    let languages = normalize_language_list(languages.iter().map(|code| code.as_ref().to_string()));
    let enabled = |code: &str| languages.iter().any(|enabled| enabled == code);
    let protected: Vec<&str> =
        PROTECTED_WORDS.iter().filter(|(code, _)| enabled(code)).flat_map(|(_, words)| words.iter().copied()).collect();
    let lists = languages.iter().filter_map(|code| FILLER_LANGUAGES.iter().find(|(known, _, _)| known == code));
    let builtin = lists.flat_map(|(_, _, list)| list.iter().copied()).filter(|word| !protected.contains(word));
    let custom = normalize_vocabulary_str(custom).into_iter().map(|term| term.to_lowercase());
    let mut seen = HashSet::new();
    builtin.map(str::to_string).chain(custom).filter(|word| seen.insert(word.clone())).collect()
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// `[\w'’-]`: a filler next to one of these is part of a longer word ("uh-huh", "uh’s").
fn is_word_edge(c: char) -> bool {
    is_word_char(c) || c == '\'' || c == '\u{2019}' || c == '-'
}

fn matches_at(text: &[char], at: usize, pattern: &[char]) -> bool {
    let same = |a: char, b: char| a == b || a.to_lowercase().eq(b.to_lowercase());
    at + pattern.len() <= text.len() && pattern.iter().zip(&text[at..]).all(|(p, t)| same(*p, *t))
}

fn space_end(chars: &[char], at: usize) -> usize {
    at + chars[at..].iter().take_while(|c| c.is_whitespace()).count()
}

/// A match from `start`: the optional comma (`pre`), the lead whitespace, the fillers, then `post`, the
/// punctuation after them, which ends the match.
struct FillerMatch {
    start: usize,
    pre: bool,
    lead: Range<usize>,
    post: Range<usize>,
}

/// Drops hesitations and repairs the surrounding punctuation and spacing, following Ownkey's pattern
/// step by step: `(,)?(^|\s+)(?<![\w'’-])(A(?:\s+A)*)(?![\w'’-])([,;:.!?…]*)(?=\s|$)` with `A` the
/// escaped fillers, longest first, ignoring case.
pub fn remove_fillers<S: AsRef<str>>(text: &str, words: &[S]) -> String {
    let mut alternatives: Vec<Vec<char>> =
        words.iter().map(|w| w.as_ref().chars().collect::<Vec<_>>()).filter(|w| !w.is_empty()).collect();
    if text.is_empty() || alternatives.is_empty() {
        return text.to_string();
    }
    // Python sorts by length with a stable sort, so ties keep the list order.
    alternatives.sort_by_key(|w| std::cmp::Reverse(w.len()));
    let (mut current, mut removed_any) = (text.to_string(), false);
    loop {
        let next = filler_pass(&current, &alternatives);
        if next == current {
            break;
        }
        (current, removed_any) = (next, true);
    }
    // Differs from Ownkey on purpose: without a filler the text is left exactly as it was,
    // instead of losing French spacing before "?" and "!" and doubled spaces.
    if removed_any {
        finish_marks(&current)
    } else {
        current
    }
}

fn filler_pass(text: &str, alternatives: &[Vec<char>]) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    let mut i = 0;
    while i < chars.len() {
        let Some(m) = filler_match_at(&chars, i, alternatives) else {
            i += 1;
            continue;
        };
        out.extend(&chars[copied..m.start]);
        let replacement = filler_replacement(&out, &chars, &m);
        out.push_str(&replacement);
        (copied, i) = (m.post.end, m.post.end);
    }
    out.extend(&chars[copied..]);
    out
}

fn filler_match_at(chars: &[char], at: usize, alternatives: &[Vec<char>]) -> Option<FillerMatch> {
    // `(,)?` is greedy: the comma is tried first.
    let with_comma = (chars[at] == ',').then(|| filler_lead(chars, at, true, alternatives)).flatten();
    with_comma.or_else(|| filler_lead(chars, at, false, alternatives))
}

fn filler_lead(chars: &[char], start: usize, pre: bool, alternatives: &[Vec<char>]) -> Option<FillerMatch> {
    let lead_start = start + usize::from(pre);
    let build =
        |lead_end, (post_start, end)| FillerMatch { start, pre, lead: lead_start..lead_end, post: post_start..end };
    // `^` comes first in the alternation and matches only at the very start of the text.
    if lead_start == 0 {
        if let Some(found) = filler_words_at(chars, 0, alternatives) {
            return Some(build(0, found));
        }
    }
    (lead_start + 1..=space_end(chars, lead_start))
        .rev()
        .filter(|&lead_end| lead_end == 0 || !is_word_edge(chars[lead_end - 1]))
        .find_map(|lead_end| filler_words_at(chars, lead_end, alternatives).map(|found| build(lead_end, found)))
}

/// `A(?:\s+A)*` followed by the lookahead, the post punctuation and the trailing lookahead.
/// Returns (end of the fillers, end of the post punctuation).
fn filler_words_at(chars: &[char], at: usize, alternatives: &[Vec<char>]) -> Option<(usize, usize)> {
    alternatives.iter().filter(|alternative| matches_at(chars, at, alternative)).find_map(|alternative| {
        let word_end = at + alternative.len();
        // The repetition is greedy: another filler after the whitespace is tried first.
        let repeated = (word_end + 1..=space_end(chars, word_end)).rev();
        let mut repeated = repeated.filter_map(|next| filler_words_at(chars, next, alternatives));
        repeated.next().or_else(|| filler_tail(chars, word_end).map(|post_end| (word_end, post_end)))
    })
}

fn filler_tail(chars: &[char], word_end: usize) -> Option<usize> {
    if word_end < chars.len() && is_word_edge(chars[word_end]) {
        return None;
    }
    let post_end = word_end + chars[word_end..].iter().take_while(|c| POST_PUNCTUATION.contains(c)).count();
    (word_end..=post_end).rev().find(|&end| end == chars.len() || chars[end].is_whitespace())
}

fn filler_replacement(out: &str, chars: &[char], m: &FillerMatch) -> String {
    // Differs from Ownkey on purpose: "before" is the text this pass has already produced, not
    // the text it started from, so a filler removed earlier in the same pass counts as gone.
    // Ownkey left a stray "." for "Uh, um." and a lowercase word after "Uh. uh. hello".
    let before = out.trim_end();
    let lead: String = chars[m.lead.clone()].iter().collect();
    let line_start = lead.contains('\n');
    let sentence_start = !m.pre && (before.is_empty() || before.ends_with(SENTENCE_END) || before.ends_with(MARK));
    // Differs from Ownkey on purpose: the whole run of sentence punctuation stays, so "uh..."
    // keeps its ellipsis and "uh?!" keeps both marks, where Ownkey kept only the first character.
    let ending: String = chars[m.post.clone()].iter().filter(|c| SENTENCE_END.contains(c)).collect();
    let comma = if m.pre { "," } else { "" };
    if line_start {
        // Keep the line break; the word that now opens the line gets its capital.
        format!("{comma}{lead}{MARK}")
    } else if sentence_start {
        // Mark the spot so the word that now opens the sentence gets its capital.
        format!("{}{MARK}", if before.is_empty() { "" } else { lead.as_str() })
    } else if !ending.is_empty() {
        ending
    } else {
        comma.to_string()
    }
}

/// Capitalizes the word after each mark and removes the marks with the whitespace they leave.
fn finish_marks(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != MARK {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let run_end = i + chars[i..].iter().take_while(|&&c| c == MARK || c.is_whitespace()).count();
        let breaks: String = chars[i..run_end].iter().filter(|&&c| c == '\n' || c == '\r').collect();
        let kept = out.trim_end_matches([' ', '\t']).len();
        if kept == 0 || out[..kept].ends_with('\n') {
            // The filler opened a line, so its indentation and the break after it go with it.
            out.truncate(kept);
        } else if !breaks.is_empty() {
            // Differs from Ownkey on purpose: a filler at the end of a sentence no longer takes
            // the line break after it along ("Hello. Um\nworld" became "Hello. World").
            out.truncate(kept);
            out.push_str(&breaks);
        }
        let word_end = run_end + chars[run_end..].iter().take_while(|&&c| !c.is_whitespace() && c != MARK).count();
        out.push_str(&capitalize(&chars[run_end..word_end]));
        i = word_end;
    }
    out.trim().to_string()
}

/// Capitalizes a plain lowercase word and leaves intentional casing such as iPhone alone.
fn capitalize(word: &[char]) -> String {
    let Some((first, rest)) = word.split_first() else {
        return String::new();
    };
    let mut upper = first.to_uppercase();
    match (upper.next(), upper.next()) {
        (Some(single), None) if first.is_lowercase() && !rest.iter().any(|c| c.is_uppercase()) => {
            std::iter::once(single).chain(rest.iter().copied()).collect()
        }
        // Differs from Ownkey on purpose: "ße" stays as it is instead of growing into "SSe".
        _ => word.iter().collect(),
    }
}

/// Replaces whole-word misspellings with their preferred spelling, ignoring case. Rules run in
/// order on the result of the previous rule, and the replacement is inserted literally.
pub fn apply_corrections(text: &str, rules: &[Correction]) -> String {
    let rules = dedupe_corrections(rules.iter().cloned());
    rules.iter().fold(text.to_string(), |text, rule| replace_whole_word(&text, &rule.from, &rule.to))
}

fn replace_whole_word(text: &str, from: &str, to: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let pattern: Vec<char> = from.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let starts_word = i == 0 || !is_word_char(chars[i - 1]);
        let end = i + pattern.len();
        if starts_word && matches_at(&chars, i, &pattern) && (end == chars.len() || !is_word_char(chars[end])) {
            out.push_str(to);
            i = end;
        } else {
            // A rejected candidate moves on by one character, as the regex engine does.
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[track_caller]
    fn check_fillers(input: &str, words: &[String], expected: &str) {
        assert_eq!(remove_fillers(input, words), expected, "input: {input:?}");
    }

    #[test]
    fn ownkey_filler_vectors() {
        // tests/test_text_cleanup.py, lines 21-76 (13.1)
        let w = filler_words(&["en", "nl"], "");
        check_fillers("I think, uh, we should ship it.", &w, "I think, we should ship it.");
        check_fillers("I think uh, we should ship it.", &w, "I think we should ship it.");
        check_fillers("I think uh we should ship it.", &w, "I think we should ship it.");
        check_fillers("Um, hello there.", &w, "Hello there.");
        check_fillers("Yes. Uh, then we left.", &w, "Yes. Then we left.");
        check_fillers("Um. Hello.", &w, "Hello.");
        check_fillers("We should go, uh.", &w, "We should go.");
        check_fillers("I think, uh. We should go.", &w, "I think. We should go.");
        check_fillers("Dat is uh uhm, ehm goed.", &w, "Dat is goed.");
        check_fillers("Dat is, eh, gewoon dus goed.", &w, "Dat is, gewoon dus goed.");
        check_fillers("Uh-huh, that is like, well, fine.", &w, "Uh-huh, that is like, well, fine.");
        check_fillers("Er is een umbrella.", &w, "Er is een umbrella.");
        check_fillers("Hmm, not sure.", &w, "Hmm, not sure.");
        check_fillers("Wir gehen um acht.", &filler_words(&["en", "de"], ""), "Wir gehen um acht.");
        check_fillers("So basically, we, basically, left.", &filler_words(&["en"], "basically"), "So we, left.");
        check_fillers("uh uh", &Vec::<String>::new(), "uh uh");
        check_fillers("", &w, "");
        check_fillers("First line, uh.\num second line", &w, "First line.\nSecond line");
        check_fillers("First line\num second line", &w, "First line\nSecond line");
        check_fillers("First line,\num second line", &w, "First line,\nSecond line");
        check_fillers("Eerste alinea.\n\nUhm tweede alinea.", &w, "Eerste alinea.\n\nTweede alinea.");
        check_fillers("Um, iPhone works.", &w, "iPhone works.");
        check_fillers("Yes. Um, eBay works.", &w, "Yes. eBay works.");
        check_fillers("Um, NASA works.", &w, "NASA works.");
    }

    #[test]
    fn pipeline() {
        // 13.4
        let only_custom = CleanupConfig {
            remove_fillers: true,
            filler_languages: vec![],
            custom_fillers: "basically".into(),
            corrections: vec![],
        };
        assert_eq!(clean("Um, we basically left.", &only_custom), "Um, we left.");
        let corrections = vec![Correction::new("own key", "Ownkey")];
        assert_eq!(
            clean("Um, own key uh works.", &CleanupConfig { corrections, ..CleanupConfig::default() }),
            "Ownkey works."
        );
        let off = CleanupConfig { remove_fillers: false, ..CleanupConfig::default() };
        assert_eq!(clean("Um, hello.", &off), "Um, hello.");
        // 13.5: a missing language list means the defaults.
        let filler_languages = normalize_filler_languages(&json!(null));
        assert_eq!(clean("Um, hello", &CleanupConfig { filler_languages, ..CleanupConfig::default() }), "Hello");
        assert_eq!(clean("", &CleanupConfig::default()), "");
    }
}
