import path from "node:path";
import sharp from "sharp";

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#090c12"/>
      <stop offset="0.55" stop-color="#0b1018"/>
      <stop offset="1" stop-color="#0d1520"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.1" r="0.7">
      <stop offset="0" stop-color="#5cc8ff" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#5cc8ff" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#2a3340" stroke-width="1" opacity="0.35"/>
    </pattern>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="18" stdDeviation="24" flood-color="#000" flood-opacity="0.5"/>
    </filter>
  </defs>

  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>

  <!-- terminal window -->
  <g filter="url(#shadow)">
    <rect x="64" y="76" width="1072" height="478" rx="18" fill="#0f141d" stroke="#2a3340" stroke-width="2"/>
    <path d="M64 118 h1072" stroke="#2a3340" stroke-width="2"/>
    <rect x="64" y="78" width="1072" height="40" rx="17" fill="#121822"/>
  </g>
  <circle cx="94" cy="98" r="6" fill="#ff5f57" opacity="0.85"/>
  <circle cx="116" cy="98" r="6" fill="#febc2e" opacity="0.85"/>
  <circle cx="138" cy="98" r="6" fill="#28c840" opacity="0.85"/>
  <text x="162" y="103" font-family="monospace" font-size="14" fill="#5c6778">justcode — interactive demo</text>
  <text x="1072" y="103" font-family="monospace" font-size="12" fill="#5c6778" text-anchor="end">scripted · no model calls</text>

  <!-- header line -->
  <text x="92" y="152" font-family="monospace" font-size="15" fill="#d8dee9" font-weight="bold">justcode</text>
  <text x="184" y="152" font-family="monospace" font-size="14" fill="#5c6778">v0.1.0</text>
  <text x="262" y="152" font-family="monospace" font-size="14" fill="#5c6778">|</text>
  <text x="286" y="152" font-family="monospace" font-size="14" fill="#8a97a8">~/code/justcode</text>
  <text x="470" y="152" font-family="monospace" font-size="14" fill="#5cc8ff">deepseek/deepseek-v4.1-flash-1017</text>
  <circle cx="790" cy="147" r="4" fill="#84d672"/>
  <text x="804" y="152" font-family="monospace" font-size="13" fill="#5c6778">online</text>
  <path d="M92 172 h1016" stroke="#2a3340" stroke-width="1"/>

  <!-- headline -->
  <text x="92" y="300" font-family="monospace" font-size="96" font-weight="bold" fill="#d8dee9" letter-spacing="-4">Just code<tspan fill="#5cc8ff">.</tspan></text>
  <text x="96" y="348" font-family="monospace" font-size="21" fill="#8a97a8">A terminal coding assistant with inline diffs, plan mode,</text>
  <text x="96" y="380" font-family="monospace" font-size="21" fill="#8a97a8">and automatic model fallback.</text>
  <text x="96" y="424" font-family="monospace" font-size="18" fill="#be95dc">No accounts. No telemetry. Any OpenAI-compatible endpoint.</text>

  <!-- install pill -->
  <rect x="92" y="456" width="642" height="52" rx="10" fill="#121822" stroke="#2a3340" stroke-width="1.5"/>
  <text x="112" y="488" font-family="monospace" font-size="16" fill="#5cc8ff">$</text>
  <text x="132" y="488" font-family="monospace" font-size="15" fill="#d8dee9">git clone …/justcode.git &amp;&amp; cd justcode &amp;&amp; ./install.sh</text>

  <!-- chips -->
  <g font-family="monospace" font-size="13" fill="#8a97a8">
    <rect x="754" y="456" width="112" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="810" y="472" text-anchor="middle">Rust TUI</text>
    <rect x="874" y="456" width="152" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="950" y="472" text-anchor="middle">OpenAI-compatible</text>
    <rect x="1034" y="456" width="74" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="1071" y="472" text-anchor="middle">MIT</text>
    <rect x="754" y="486" width="122" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="815" y="502" text-anchor="middle">plan mode</text>
    <rect x="884" y="486" width="142" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="955" y="502" text-anchor="middle">fallback models</text>
    <rect x="1034" y="486" width="100" height="24" rx="12" fill="none" stroke="#2a3340"/>
    <text x="1084" y="502" text-anchor="middle">no telemetry</text>
  </g>
</svg>
`;

await sharp(Buffer.from(svg))
  .png()
  .toFile(path.join(import.meta.dirname, "..", "public", "og.png"));
console.log("wrote public/og.png");
