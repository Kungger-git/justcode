//! Parse unified diffs into structured lines and compute word-level changes
//! for adjacent removed/added lines.

/// Character ranges to highlight inside a line.
pub type Ranges = Vec<(usize, usize)>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffKind {
    Context,
    Add,
    Remove,
    Header,
    Hunk,
}

#[derive(Debug, Clone)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub old_no: Option<u32>,
    pub new_no: Option<u32>,
    pub text: String,
    /// Character ranges to highlight, used by removed lines.
    pub old_highlights: Ranges,
    /// Character ranges to highlight, used by added lines.
    pub new_highlights: Ranges,
}

impl DiffLine {
    pub fn highlights(&self) -> &[(usize, usize)] {
        match self.kind {
            DiffKind::Remove => &self.old_highlights,
            DiffKind::Add => &self.new_highlights,
            _ => &[],
        }
    }
}

/// True when `text` looks like a unified diff. Tool output is only rendered as
/// a structured diff when this returns true, so `cat` output cannot masquerade
/// as edits.
pub fn looks_like_diff(text: &str) -> bool {
    text.lines().any(|line| line.starts_with("@@ "))
        && text.lines().any(|line| {
            line.starts_with("--- ") || line.starts_with("diff --git ") || line.starts_with("+++ ")
        })
}

pub fn parse(text: &str) -> Vec<DiffLine> {
    let mut lines: Vec<DiffLine> = Vec::new();
    let mut old_no = 0u32;
    let mut new_no = 0u32;
    let mut in_hunk = false;

    for raw in text.lines() {
        if raw.starts_with("diff ") || raw.starts_with("index ") || raw.starts_with("new file ") {
            lines.push(plain(DiffKind::Header, raw));
            continue;
        }
        if raw.starts_with("--- ") || raw.starts_with("+++ ") {
            lines.push(plain(DiffKind::Header, raw));
            continue;
        }
        if let Some((old, new)) = parse_hunk(raw) {
            old_no = old;
            new_no = new;
            in_hunk = true;
            lines.push(plain(DiffKind::Hunk, raw));
            continue;
        }
        if !in_hunk {
            lines.push(plain(DiffKind::Header, raw));
            continue;
        }
        let (kind, marker) = match raw.chars().next() {
            Some('+') => (DiffKind::Add, 1),
            Some('-') => (DiffKind::Remove, 1),
            Some(' ') | None => (DiffKind::Context, 1),
            _ => {
                lines.push(plain(DiffKind::Header, raw));
                continue;
            }
        };
        let text = if raw.is_empty() {
            String::new()
        } else {
            raw.chars().skip(marker).collect()
        };
        let (line_old, line_new) = match kind {
            DiffKind::Add => {
                let value = Some(new_no);
                new_no = new_no.saturating_add(1);
                (None, value)
            }
            DiffKind::Remove => {
                let value = Some(old_no);
                old_no = old_no.saturating_add(1);
                (value, None)
            }
            DiffKind::Context => {
                let value = (Some(old_no), Some(new_no));
                old_no = old_no.saturating_add(1);
                new_no = new_no.saturating_add(1);
                value
            }
            _ => (None, None),
        };
        lines.push(DiffLine {
            kind,
            old_no: line_old,
            new_no: line_new,
            text,
            old_highlights: Vec::new(),
            new_highlights: Vec::new(),
        });
    }

    highlight_word_changes(&mut lines);
    lines
}

fn plain(kind: DiffKind, text: &str) -> DiffLine {
    DiffLine {
        kind,
        old_no: None,
        new_no: None,
        text: text.to_string(),
        old_highlights: Vec::new(),
        new_highlights: Vec::new(),
    }
}

fn parse_hunk(line: &str) -> Option<(u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let (old, rest) = rest.split_once(' ')?;
    let (new, _) = rest.strip_prefix('+')?.split_once(' ')?;
    let old = old.split(',').next()?.parse().ok()?;
    let new = new.split(',').next()?.parse().ok()?;
    Some((old, new))
}

fn highlight_word_changes(lines: &mut [DiffLine]) {
    let mut index = 0usize;
    while index < lines.len() {
        if lines[index].kind != DiffKind::Remove {
            index += 1;
            continue;
        }
        let remove_start = index;
        while index < lines.len() && lines[index].kind == DiffKind::Remove {
            index += 1;
        }
        let remove_end = index;
        let add_start = index;
        while index < lines.len() && lines[index].kind == DiffKind::Add {
            index += 1;
        }
        let add_end = index;
        if add_start == add_end {
            continue;
        }
        for offset in 0..(remove_end - remove_start).min(add_end - add_start) {
            let old_index = remove_start + offset;
            let new_index = add_start + offset;
            let (old_ranges, new_ranges) =
                word_diff(&lines[old_index].text, &lines[new_index].text);
            lines[old_index].old_highlights = old_ranges;
            lines[new_index].new_highlights = new_ranges;
        }
    }
}

/// Tokenise into runs of alphanumeric characters plus single non-space
/// characters, preserving enough structure to highlight changed words without
/// repainting whitespace.
fn tokens(text: &str) -> Vec<(usize, usize, &str)> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut out: Vec<(usize, usize, &str)> = Vec::new();
    let mut start = 0usize;
    let mut in_word = false;
    for (position, ch) in chars.iter().copied() {
        let word = ch.is_alphanumeric() || ch == '_';
        if position == 0 {
            start = 0;
            in_word = word;
            continue;
        }
        if word != in_word || ch.is_whitespace() || !word {
            let byte_start = start;
            let byte_end = position;
            out.push((byte_start, byte_end, &text[byte_start..byte_end]));
            start = position;
            in_word = word;
        }
    }
    if start < text.len() {
        out.push((start, text.len(), &text[start..]));
    }
    out
}

/// Return changed character ranges in each line.
fn word_diff(old: &str, new: &str) -> (Ranges, Ranges) {
    if old.is_empty() || new.is_empty() {
        return (
            if old.is_empty() {
                Vec::new()
            } else {
                vec![(0, old.chars().count())]
            },
            if new.is_empty() {
                Vec::new()
            } else {
                vec![(0, new.chars().count())]
            },
        );
    }
    let old_tokens = tokens(old);
    let new_tokens = tokens(new);
    if old_tokens.is_empty() || new_tokens.is_empty() || old_tokens.len() + new_tokens.len() > 500 {
        return prefix_suffix_diff(old, new);
    }

    let n = old_tokens.len();
    let m = new_tokens.len();
    let mut table = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            table[i][j] = if old_tokens[i].2 == new_tokens[j].2 {
                table[i + 1][j + 1] + 1
            } else {
                table[i + 1][j].max(table[i][j + 1])
            };
        }
    }

    let mut old_changed = Vec::new();
    let mut new_changed = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if old_tokens[i].2 == new_tokens[j].2 {
            i += 1;
            j += 1;
        } else if table[i + 1][j] >= table[i][j + 1] {
            old_changed.push(old_tokens[i]);
            i += 1;
        } else {
            new_changed.push(new_tokens[j]);
            j += 1;
        }
    }
    while i < n {
        old_changed.push(old_tokens[i]);
        i += 1;
    }
    while j < m {
        new_changed.push(new_tokens[j]);
        j += 1;
    }

    (
        merge_ranges(old_changed, old),
        merge_ranges(new_changed, new),
    )
}

fn merge_ranges(tokens: Vec<(usize, usize, &str)>, text: &str) -> Vec<(usize, usize)> {
    let char_at = |byte: usize| text[..byte].chars().count();
    let mut ranges: Vec<(usize, usize)> = tokens
        .into_iter()
        .map(|(start, end, _)| (start, end))
        .collect();
    ranges.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in ranges {
        if let Some(last) = merged.last_mut()
            && last.1 == start
        {
            last.1 = end;
            continue;
        }
        merged.push((start, end));
    }
    merged
        .into_iter()
        .map(|(start, end)| (char_at(start), char_at(end)))
        .collect()
}

fn prefix_suffix_diff(old: &str, new: &str) -> (Ranges, Ranges) {
    let old_chars: Vec<char> = old.chars().collect();
    let new_chars: Vec<char> = new.chars().collect();
    let prefix = old_chars
        .iter()
        .zip(&new_chars)
        .take_while(|(a, b)| a == b)
        .count();
    let suffix = old_chars
        .iter()
        .rev()
        .zip(new_chars.iter().rev())
        .take_while(|(a, b)| a == b)
        .count()
        .min(old_chars.len().saturating_sub(prefix))
        .min(new_chars.len().saturating_sub(prefix));
    let old_end = old_chars.len().saturating_sub(suffix);
    let new_end = new_chars.len().saturating_sub(suffix);
    (
        if prefix < old_end {
            vec![(prefix, old_end)]
        } else {
            Vec::new()
        },
        if prefix < new_end {
            vec![(prefix, new_end)]
        } else {
            Vec::new()
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "--- a/src/provider.ts\n+++ b/src/provider.ts\n@@ -118,4 +118,8 @@\n-  const delay = Math.min(2 ** attempt * 250, 8000);\n+  const header = response?.headers.get('retry-after');\n+  const hinted = header ? Number(header) * 1000 : Number.NaN;\n+  const delay = Number.isFinite(hinted)\n   await sleep(delay);\n";

    #[test]
    fn detects_and_parses_unified_diffs() {
        assert!(looks_like_diff(SAMPLE));
        let lines = parse(SAMPLE);
        assert_eq!(lines[0].kind, DiffKind::Header);
        assert_eq!(lines[2].kind, DiffKind::Hunk);
        let removed = lines
            .iter()
            .find(|line| line.kind == DiffKind::Remove)
            .unwrap();
        assert_eq!(removed.old_no, Some(118));
        assert!(!removed.old_highlights.is_empty());
        let added = lines
            .iter()
            .find(|line| line.kind == DiffKind::Add)
            .unwrap();
        assert_eq!(added.new_no, Some(118));
        assert!(!added.new_highlights.is_empty());
        let context = lines
            .iter()
            .find(|line| line.kind == DiffKind::Context)
            .unwrap();
        assert_eq!(context.old_no, Some(119));
        assert_eq!(context.new_no, Some(121));
    }

    #[test]
    fn ordinary_output_is_not_a_diff() {
        assert!(!looks_like_diff("+ ordinary\n- ordinary"));
        assert!(!looks_like_diff("> tests passed"));
    }

    #[test]
    fn word_highlights_fall_back_for_very_long_lines() {
        let long = "a ".repeat(600);
        let (old, new) = word_diff(&format!("{long}x"), &format!("{long}y"));
        assert_eq!(old.len(), 1);
        assert_eq!(new.len(), 1);
    }
}
