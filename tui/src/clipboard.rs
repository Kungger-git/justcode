//! Clipboard support over OSC 52, which works through ssh and tmux without
//! requiring a native clipboard library.

use std::io::Write;

/// Copy `text` to the terminal's clipboard. Terminals that do not implement
/// OSC 52 simply ignore the escape sequence.
pub fn copy(text: &str, tmux: bool) -> std::io::Result<()> {
    let encoded = base64(text.as_bytes());
    let sequence = format!("\x1b]52;c;{encoded}\x07");
    let mut stdout = std::io::stdout();
    if tmux {
        // tmux wraps OSC 52 in its own passthrough escape and requires the
        // sequence to be doubled through its command channel.
        write!(
            stdout,
            "\x1bPtmux;\x1b{}\x1b\\",
            sequence.replace('\x1b', "\x1b\x1b")
        )?;
    } else {
        write!(stdout, "{sequence}")?;
    }
    stdout.flush()
}

pub fn is_tmux() -> bool {
    std::env::var_os("TMUX").is_some()
}

fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0b0000_0011) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0b0000_1111) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0b0011_1111) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_padding_correctly() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"hello world"), "aGVsbG8gd29ybGQ=");
    }
}
