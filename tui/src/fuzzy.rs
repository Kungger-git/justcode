//! A small, dependency-free fuzzy matcher shared by the picker and the
//! composer's `@file` and `/command` completions.

/// Score `candidate` against `query`. `None` means the query does not match.
/// Higher scores are better. Matching is case-insensitive by convention; call
/// this with lowercased inputs for predictable results.
pub fn score(candidate: &str, query: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(0);
    }
    let mut index = 0usize;
    let mut total = 0i32;
    let mut streak = 0i32;
    let mut previous: Option<usize> = None;
    let mut first_match: Option<usize> = None;
    for needle in query.chars() {
        let found = candidate[index..].find(needle)? + index;
        first_match.get_or_insert(found);
        streak = if previous == Some(found.saturating_sub(1)) {
            streak + 1
        } else {
            0
        };
        total += 1 + streak * 2;
        if found == 0 || candidate.as_bytes().get(found - 1) == Some(&b'/') {
            total += 4;
        }
        previous = Some(found);
        index = found + needle.len_utf8();
    }
    Some(total - (candidate.len() / 20) as i32 - (first_match.unwrap_or(0) / 4) as i32)
}

/// Rank `items` by fuzzy score, preserving the original order for ties.
pub fn rank<T>(items: &[T], query: &str, key: impl Fn(&T) -> String) -> Vec<usize> {
    let query = query.to_ascii_lowercase();
    let mut scored: Vec<(i32, usize)> = items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| {
            score(&key(item).to_ascii_lowercase(), &query).map(|score| (score, index))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, index)| index).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_subsequences_and_prefers_prefixes() {
        assert!(score("src/main.rs", "srm").is_some());
        assert!(score("src/main.rs", "zzz").is_none());
        assert!(score("src/main.rs", "src").unwrap() > score("other/src.rs", "src").unwrap());
    }

    #[test]
    fn ranks_best_match_first() {
        let items = ["src/app.rs", "src/main.rs", "docs/readme.md"];
        let ranked = rank(&items, "main", |item| item.to_string());
        assert_eq!(items[ranked[0]], "src/main.rs");
    }

    #[test]
    fn empty_query_keeps_order() {
        let items = ["b", "a"];
        assert_eq!(rank(&items, "", |item| item.to_string()), vec![0, 1]);
    }
}
